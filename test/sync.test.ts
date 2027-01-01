/**
 * The project file is the whole state: what the person does in the editor
 * (edits, playhead, marks, selection, zoom, snapping, panel) is saved there as
 * it happens, and an agent that only rewrites the file moves the whole screen.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import { copyFile, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { makeSample } from "../examples/make-sample.js";
import { contentKey } from "../src/core/content-key.js";
import { APP_RELEASES_URL } from "../src/schema/doc-version.js";
import { loadProject } from "../src/core/project-io.js";
import { render } from "../src/render/render.js";
import type { Project, ProjectInput } from "../src/schema/project.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import { comparePreview } from "./compare.js";
import { freshDir } from "./helpers.js";

const ROOT = path.resolve(import.meta.dirname, "..");

let dir: string;
let file: string;
let srv: RunningServer;
let browser: Browser;
let page: Page;
const errors: string[] = [];

const onDisk = async () => JSON.parse(await readFile(file, "utf8")) as Project;
const inUi = () => page.evaluate(() => structuredClone(window.chrisCut.store.project)) as Promise<Project>;
/** What an agent does: rewrite the project file (no API, no UI). */
const agentWrites = (p: unknown) => writeFile(file, JSON.stringify(p, null, 2));

beforeAll(async () => {
  dir = await freshDir("sync");
  file = await makeSample(dir, { long: false });
  srv = await startServer({ projectFile: file, port: 0, log: false, recursosDir: path.join(dir, "Recursos") });
  browser = await chromium.launch({ args: ["--enable-blink-features=CanvasDrawElement"] });
  page = await browser.newPage({ viewport: { width: 1500, height: 900 } });
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(() => localStorage.setItem("chrisCut.chatOpen", "0"));
  await page.goto(srv.url);
  await page.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 90_000 });
});

afterAll(async () => {
  await browser?.close();
  await srv?.close();
});

describe("editor → project file", () => {
  it("saves the playhead, marks, selection, zoom, snapping and panel as they change", async () => {
    await page.evaluate(() => window.chrisCut.seek(1));
    await page.keyboard.press("i");
    await page.evaluate(() => window.chrisCut.seek(3));
    await page.keyboard.press("o");
    await page.evaluate(() => window.chrisCut.seek(2.5));
    await page.locator('[data-clip="c3"]').click({ position: { x: 4, y: 8 } });
    await page.evaluate(() => window.chrisCut.seek(2.5));
    await page.keyboard.press("=");
    await page.keyboard.press("s");
    await page.click('#leftTabs button[data-tab="recursos"]');
    await expect
      .poll(async () => (await onDisk()).editor, { timeout: 10000 })
      .toMatchObject({ playhead: 2.5, in: 1, out: 3, selection: { kind: "clip", id: "c3" }, snap: false, panel: "recursos" });
    expect((await onDisk()).editor!.zoom).toBeGreaterThan(2);
  });

  it("the editor state is not an undo step", async () => {
    const before = (await inUi()).clips.length;
    await page.evaluate(() => window.chrisCut.store.undo());
    expect((await inUi()).clips.length).toBe(before);
    expect((await inUi()).editor?.in).toBe(1);
  });

  it("reopening the page restores it", async () => {
    await page.reload();
    await page.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 90_000 });
    await expect.poll(() => page.evaluate(() => window.chrisCut.state().time)).toBeCloseTo(2.5, 2);
    expect(await page.evaluate(() => window.chrisCut.state().selection)).toEqual({ kind: "clip", id: "c3" });
    expect(await page.locator("#recursos").isHidden()).toBe(false);
    expect(await page.locator(".tl-toolbar .magnet").getAttribute("class")).not.toContain("on");
    expect(await page.locator(".tl-marks").count()).toBe(1);
  });
});

describe("project file → editor (an agent edits the file)", () => {
  it("new file, track, clip with keyframes, dissolve, chroma, subtitles, format and editor state all show up", async () => {
    await copyFile(path.join(dir, "media", "logo.png"), path.join(dir, "media", "selo.png"));
    const p = (await onDisk()) as ProjectInput;
    p.assets!.push({ id: "selo", type: "image", path: "media/selo.png" });
    p.tracks!.push({ id: "v9", name: "Selo" });
    p.clips!.push({
      id: "s1",
      asset: "selo",
      track: "v9",
      start: 0.5,
      duration: 3,
      transform: { fit: "none", x: 300, y: 300, scale: 0.6 },
      keyframes: { rotation: [{ t: 0, v: 0 }, { t: 3, v: 90 }] },
      transitionOut: { type: "dissolve", duration: 0.5 },
    });
    p.clips!.find((c) => c.id === "t1")!.chromaKey = { color: "#00FF00", similarity: 0.3 };
    p.subtitles = { ...p.subtitles, items: [{ start: 0, end: 3.9, text: "Escrito pela IA" }] };
    p.editor = { playhead: 1.75, in: 0.5, out: 3.5, selection: { kind: "clip", id: "s1" }, zoom: 120, snap: true, panel: "library" };
    await agentWrites(p);

    await page.waitForFunction(() => window.chrisCut.store.project.clips.some((c) => c.id === "s1"), null, { timeout: 15000 });
    await expect.poll(() => page.evaluate(() => window.chrisCut.state().time)).toBeCloseTo(1.75, 2);
    const ui = await inUi();
    expect(ui.editor).toMatchObject({ in: 0.5, out: 3.5, zoom: 120 });
    expect(await page.evaluate(() => window.chrisCut.state().selection)).toEqual({ kind: "clip", id: "s1" });
    expect(await page.evaluate(() => window.chrisCut.engine.timeline!.clips.some((c) => c.clip.id === "s1"))).toBe(true);
    expect(await page.locator('[data-clip="s1"]').count()).toBe(1);
    expect(await page.locator(".tl-head", { hasText: "Selo" }).count()).toBeGreaterThan(0);
    expect(await page.locator(".tl-toolbar .magnet").getAttribute("class")).toContain("on");
    expect(await page.locator("#library").isHidden()).toBe(false);
    expect(await page.locator("#inspector .insp-name").evaluate((e: HTMLInputElement) => e.value || e.placeholder)).toContain("selo");
    // The ruler at 120 px/s: 1 s apart = 120 px.
    const x = await page.locator(".tl-playhead").evaluate((e) => parseFloat((e as HTMLElement).style.left));
    expect(x).toBeCloseTo(1.75 * 120, 0);
  });

  it("and the preview matches the render of that file", async () => {
    await page.waitForFunction(() => window.chrisCut.store.saveState === "saved");
    const out = (await render(await loadProject(file))).output;
    await page.evaluate(() => window.chrisCut.engine.ready());
    await page.evaluate(() => window.chrisCut.store.select(null));
    for (const t of [1.7, 3.2]) {
      const r = await comparePreview(page, out, t, path.join(dir, `sync-${t}.png`));
      console.log(`sync t=${t}: mean diff ${r.mean.toFixed(2)}, pixels off ${(r.bad * 100).toFixed(2)}%`);
      expect(r.mean, `t=${t}`).toBeLessThan(12);
    }
  });

  it("undo takes back the agent's edit but keeps the playhead", async () => {
    await page.evaluate(() => window.chrisCut.seek(1.25));
    await page.evaluate(() => window.chrisCut.store.undo());
    expect((await inUi()).clips.some((c) => c.id === "s1")).toBe(false);
    expect(await page.evaluate(() => window.chrisCut.state().time)).toBeCloseTo(1.25, 2);
    await page.evaluate(() => window.chrisCut.store.redo());
    await expect.poll(async () => (await onDisk()).clips.some((c) => c.id === "s1")).toBe(true);
  });

  it("a wrong path only leaves that clip out", async () => {
    const p = await onDisk();
    p.assets.push({ id: "sumiu", type: "video", path: "media/nao-existe.mp4" });
    p.clips.push({ ...p.clips.find((c) => c.id === "c3")!, id: "x1", asset: "sumiu" });
    await agentWrites(p);
    await page.waitForFunction(() => window.chrisCut.store.project.clips.some((c) => c.id === "x1"), null, { timeout: 15000 });
    // (named as the person knows it: the file's name, not the project's id)
    await expect.poll(() => page.locator("#message").textContent()).toContain("nao-existe.mp4");
    const ids = await page.evaluate(() => window.chrisCut.engine.timeline?.clips.map((c) => c.clip.id) ?? []);
    expect(ids).toContain("s1");
    expect(ids).not.toContain("x1");
  });

  it("a save based on an older version never overwrites what the agent wrote", async () => {
    await page.waitForFunction(() => window.chrisCut.store.saveState === "saved");
    const old = (await (await fetch(srv.url + "/api/project")).json()).project as Project;
    const base = contentKey(old);
    const agent = structuredClone(old);
    agent.subtitles.items[0].text = "Agente";
    await agentWrites(agent);
    const put = (p: Project) => fetch(srv.url + "/api/project", { method: "PUT", headers: { "content-type": "application/json", "x-chris-base": base }, body: JSON.stringify(p) });
    // Right away (before the file watcher): the editor saves only a new playhead → merged.
    const r1 = await put({ ...old, editor: { ...old.editor, playhead: 3 } });
    expect(r1.status).toBe(200);
    expect((await onDisk()).subtitles.items[0].text).toBe("Agente");
    expect((await onDisk()).editor?.playhead).toBe(3);
    // An edit made on the old version → refused with the current project.
    const mine = structuredClone(old);
    mine.subtitles.items[0].text = "Tela";
    const r2 = await put(mine);
    expect(r2.status).toBe(409);
    expect(((await r2.json()).details.project as Project).subtitles.items[0].text).toBe("Agente");
    expect((await onDisk()).subtitles.items[0].text).toBe("Agente");
    await expect.poll(async () => (await inUi()).subtitles.items[0].text).toBe("Agente");
  });

  it("a file from a newer ChrisCut keeps the last good state and offers the update", async () => {
    const good = await readFile(file, "utf8");
    await writeFile(file, JSON.stringify({ ...JSON.parse(good), version: "999.0.0" }, null, 2));
    const button = page.locator("#message a.update-app");
    await expect.poll(() => button.count(), { timeout: 10000 }).toBe(1);
    expect(await button.getAttribute("href")).toBe(APP_RELEASES_URL);
    expect(await button.getAttribute("target")).toBe("_blank");
    expect(await page.locator("#message").textContent()).toContain("999.0.0");
    await writeFile(file, good);
    await expect.poll(() => page.locator("#message a.update-app").count(), { timeout: 10000 }).toBe(0);
  });

  it("a broken file keeps the last good state on screen and says what is wrong", async () => {
    const before = (await inUi()).clips.length;
    await writeFile(file, '{ "clips": [ ');
    await expect.poll(() => page.locator("#message").textContent(), { timeout: 10000 }).toMatch(/project file on disk has an error/);
    expect((await inUi()).clips.length).toBe(before);
    expect(await page.evaluate(() => window.chrisCut.state().clips)).toBeGreaterThan(0);
  });

  it("no errors in the page", () => {
    expect(errors).toEqual([]);
  });
});
