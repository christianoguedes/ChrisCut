/**
 * The import journey on the server (docs/PLAN-SEMANTIC-SEARCH.md, section 7):
 *  - a file registered where it is (what a drop in the desktop app does, like
 *    the "＋" dialog) is not copied, and shows as missing when its drive goes;
 *  - the settings `importCopy` and `backgroundOnBattery` are read and saved;
 *  - the power source (POST /api/background {onBattery}, sent by the desktop
 *    app's power watcher) holds the background lane, and the setting lets it
 *    work on battery;
 *  - proxies are made timeline first, then the shortest, and a job the person
 *    asked for starts before the proxies still waiting.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { EventEmitter } from "node:events";
import { existsSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { runFfmpeg } from "../src/core/ffmpeg.js";
import type { MediaInfo } from "../src/core/probe.js";
import { watchPower, type PowerSource } from "../src/electron/power.js";
import { ProjectSchema } from "../src/schema/project.js";
import { JobQueue } from "../src/server/jobs.js";
import { LARGE_IMPORT, proxyOrder, proxyPlan } from "../src/server/proxy-order.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import { UserSettings } from "../src/server/settings.js";
import type { BackgroundState, ProjectSnapshot, SettingsView } from "../src/server/types.js";
import { freshDir } from "./helpers.js";

let srv: RunningServer;
let dir: string;
let settings: UserSettings;
/** A file outside the project folder ("another drive"). */
let outside: string;

const api = (p: string, init?: RequestInit) => fetch(srv.url + p, init);
const send = (p: string, body: unknown, method = "POST") => api(p, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const lane = async () => (await (await api("/api/background")).json()) as BackgroundState;

beforeAll(async () => {
  dir = await freshDir("import-journey");
  const proj = path.join(dir, "proj");
  await mkdir(proj, { recursive: true });
  await mkdir(path.join(dir, "card"), { recursive: true });
  outside = path.join(dir, "card", "clip one.mp4");
  await runFfmpeg(["-f", "lavfi", "-i", "testsrc2=s=160x90:r=15:d=1", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", outside]);
  const file = path.join(proj, "journey.chris");
  await writeFile(file, JSON.stringify({ assets: [], tracks: [{ id: "v1" }], clips: [] }));
  settings = await new UserSettings(path.join(dir, "settings", "settings.json")).load();
  srv = await startServer({ projectFile: file, port: 0, log: false, renderHyperframes: false, encoderProbe: async () => false, settings, desktop: true });
});
afterAll(async () => srv?.close());

describe("import: a file used where it is", () => {
  it("is registered by its path, not copied, and is missing when its drive goes away", async () => {
    const r = await send("/api/assets", { paths: [outside] });
    expect(r.status).toBe(201);
    const { ids } = (await r.json()) as { ids: string[] };
    let s = (await (await api("/api/project")).json()) as ProjectSnapshot;
    const asset = s.project.assets.find((a) => a.id === ids[0])!;
    // Outside the project folder: the project keeps the full path, and no copy is made.
    expect(asset.path).toBe(path.resolve(outside));
    expect(existsSync(path.join(dir, "proj", "media"))).toBe(false);
    expect(s.media[ids[0]]).toMatchObject({ kind: "video", width: 160, height: 90 });
    expect(s.missing).toEqual([]);
    // Usable at once: served from where it is while its proxy is made.
    expect((await api(`/media/${ids[0]}?variant=original`)).status).toBe(200);
    await expect.poll(async () => ((await (await api("/api/project")).json()) as ProjectSnapshot).media[ids[0]]?.proxyReady, { timeout: 60_000 }).toBe(true);

    // The drive is unplugged: the project opens, and the file shows as missing (as "＋" imports do).
    const away = `${outside}.away`;
    await rename(outside, away);
    s = (await (await send("/api/project/open", { file: s.file })).json()) as ProjectSnapshot;
    expect(s.missing).toEqual([ids[0]]);
    expect(s.media[ids[0]]).toBeUndefined();
    expect(s.project.assets.map((a) => a.id)).toEqual(ids);
    // Plugged in again: it is back, nothing to relink.
    await rename(away, outside);
    s = (await (await send("/api/project/open", { file: s.file })).json()) as ProjectSnapshot;
    expect(s.missing).toEqual([]);
    expect(s.media[ids[0]]?.kind).toBe("video");
  });
});

describe("import: settings", () => {
  it("“copy into the project” and “background work on battery” are off by default, saved, and read back", async () => {
    let v = (await (await api("/api/settings")).json()) as SettingsView;
    expect(v).toMatchObject({ importCopy: false, backgroundOnBattery: false, desktop: true });
    v = (await (await send("/api/settings", { importCopy: true }, "PUT")).json()) as SettingsView;
    expect(v).toMatchObject({ importCopy: true, backgroundOnBattery: false });
    expect(JSON.parse(await readFile(settings.file, "utf8"))).toMatchObject({ importCopy: true });
    // Not a boolean: ignored.
    v = (await (await send("/api/settings", { importCopy: "no", backgroundOnBattery: 1 }, "PUT")).json()) as SettingsView;
    expect(v).toMatchObject({ importCopy: true, backgroundOnBattery: false });
    v = (await (await send("/api/settings", { importCopy: false }, "PUT")).json()) as SettingsView;
    expect(v.importCopy).toBe(false);
  });
});

describe("background work and the power source", () => {
  it("waits on battery, works when plugged in, and on battery too when Settings allows it", async () => {
    // The person's own jobs (the proxy of the import above) hold the lane too: wait for them.
    await expect.poll(async () => ((await (await api("/api/jobs")).json()) as { status: string }[]).every((j) => j.status !== "queued" && j.status !== "running"), { timeout: 60_000 }).toBe(true);
    // The desktop app's watcher over a fake powerMonitor, posting to this server.
    const monitor = Object.assign(new EventEmitter(), { battery: true, isOnBatteryPower: () => monitor.battery });
    let url: string | undefined;
    const power = watchPower(monitor as unknown as PowerSource, () => url);
    // No server yet (the start screen): nothing is sent, nothing breaks.
    await power.report();
    url = srv.url;
    // The server starts while on battery.
    await power.report();

    let steps = 0;
    let waitingAgain = false;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const task = srv.lane.add("test:index", "footage", "index.mp4", async (ctx) => {
      await ctx.turn();
      steps++;
      await gate;
      waitingAgain = true;
      await ctx.turn();
      steps++;
      return "done";
    });
    await expect.poll(lane).toMatchObject({ hold: "battery", running: { key: "test:index", kind: "footage" } });
    expect(steps).toBe(0);

    // Plugged in: it goes on by itself.
    monitor.battery = false;
    monitor.emit("on-ac");
    await expect.poll(() => steps).toBe(1);
    expect((await lane()).hold).toBeNull();

    // Unplugged in the middle of the work: it holds at its next turn.
    monitor.battery = true;
    monitor.emit("on-battery");
    await expect.poll(lane).toMatchObject({ hold: "battery" });
    release();
    await expect.poll(() => waitingAgain).toBe(true);
    expect(await lane()).toMatchObject({ hold: "battery", running: { key: "test:index" } });
    expect(steps).toBe(1);

    // "Keep working" on battery (Settings).
    const v = (await (await send("/api/settings", { backgroundOnBattery: true }, "PUT")).json()) as SettingsView;
    expect(v.backgroundOnBattery).toBe(true);
    await expect(task).resolves.toBe("done");
    expect(steps).toBe(2);
    await expect.poll(lane).toMatchObject({ hold: null, running: null, queued: 0 });

    await send("/api/settings", { backgroundOnBattery: false }, "PUT");
    monitor.battery = false;
    monitor.emit("on-ac");
  });

  it("the route ignores what is not a boolean", async () => {
    const r = await send("/api/background", { onBattery: "yes" });
    expect(r.status).toBe(200);
    const held = srv.lane.add("test:quick", "footage", "x", async (ctx) => {
      await ctx.turn();
      return 1;
    });
    await expect(held).resolves.toBe(1);
  });
});

describe("proxies of a large import", () => {
  const info = (p: string, duration: number) => ({ path: p, kind: "video", duration }) as unknown as MediaInfo;

  it("are made timeline first (in the order it plays), then from the shortest", () => {
    const project = ProjectSchema.parse({
      assets: ["long", "short", "late", "first", "mid", "gone"].map((id) => ({ id, type: "video", path: `${id}.mp4` })),
      tracks: [{ id: "v1" }],
      clips: [
        { id: "c1", asset: "late", track: "v1", start: 8, in: 0, out: 1 },
        { id: "c2", asset: "first", track: "v1", start: 0, in: 0, out: 1 },
        { id: "c3", asset: "late", track: "v1", start: 20, in: 0, out: 1 },
      ],
    });
    const media = new Map<string, MediaInfo>([
      ["long", info("long.mp4", 7200)],
      ["short", info("short.mp4", 12)],
      ["late", info("late.mp4", 900)],
      ["first", info("first.mp4", 3000)],
      ["mid", info("mid.mp4", 60)],
      // "gone" is missing: no media, no proxy.
    ]);
    expect(proxyOrder(project, media).map((m) => m.path)).toEqual(["first.mp4", "late.mp4", "short.mp4", "mid.mp4", "long.mp4"]);

    // Five videos waiting: a large import, made gently (about half the cores each, lower priority).
    expect(LARGE_IMPORT).toBe(3);
    const plan = proxyPlan(project, media, () => false);
    expect(plan.order.map((m) => m.path)).toEqual(["first.mp4", "late.mp4", "short.mp4", "mid.mp4", "long.mp4"]);
    expect(plan.gentle).toBe(true);
    // A file or two at a time: at full speed, as before. Photos, sounds and animations wait for no proxy.
    const done = new Set(["first.mp4", "late.mp4", "short.mp4"]);
    expect(proxyPlan(project, media, (m) => done.has(m.path)).gentle).toBe(false);
    media.set("gone", { ...info("gone.png", 0), kind: "image" } as MediaInfo);
    expect(proxyPlan(project, media, (m) => done.has(m.path)).gentle).toBe(false);
    expect(proxyPlan(project, media, (m) => m.path === "first.mp4").gentle).toBe(true);
  });

  it("wait for what the person asked for: a render or a transcription starts before the proxies still queued", async () => {
    const q = new JobQueue(1);
    const started: string[] = [];
    const gates = new Map<string, () => void>();
    const task = (name: string) => () =>
      new Promise<void>((r) => {
        started.push(name);
        gates.set(name, r);
      });
    q.add("proxy", "p1", task("p1"), { background: true });
    q.add("proxy", "p2", task("p2"), { background: true });
    q.add("proxy", "p3", task("p3"), { background: true });
    const asked = q.add("transcribe", "t", task("t"), { assetId: "a" });
    q.add("render", "r", task("r"));
    // `background` is the queue's own business: it is not part of the job the pages see.
    expect(asked).not.toHaveProperty("background");
    expect(asked.assetId).toBe("a");
    // The first proxy was already running: it is not stopped.
    expect(started).toEqual(["p1"]);
    for (const next of ["p1", "t", "r", "p2", "p3"]) {
      await expect.poll(() => started.at(-1)).toBe(next);
      gates.get(next)!();
    }
    await expect.poll(() => q.list().every((j) => j.status === "done")).toBe(true);
    expect(started).toEqual(["p1", "t", "r", "p2", "p3"]);
  });
});
