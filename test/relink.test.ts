/**
 * A file that is not where it was (web/src/ui/relink.ts, `POST /api/assets/:id/relink`):
 * red in the library and on the timeline, a red card in the preview, and "Locate file…"
 * in each of the three; the other missing files of the same folder are linked in the
 * same step, and a transcript made for the file goes on counting.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { makeSample } from "../examples/make-sample.js";
import { folderName } from "../src/core/folder-names.js";
import { CACHE_DIR } from "../src/core/proxy.js";
import { t, tn } from "../src/i18n/index.js";
import type { Project } from "../src/schema/project.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import { mediaKey } from "../src/server/transcribe.js";
import type { JobSummary, ProjectSnapshot } from "../src/server/types.js";
import { missingAt } from "../src/core/missing-media.js";
import { freshDir } from "./helpers.js";

let srv: RunningServer;
let browser: Browser;
let page: Page;
let dir: string;

const snap = async () => (await (await fetch(srv.url + "/api/project")).json()) as ProjectSnapshot;
const relink = (id: string, file: string) => fetch(`${srv.url}/api/assets/${id}/relink`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ path: file }) });
const seek = (time: number) => page.evaluate((x) => (window as unknown as { chrisCut: { seek(t: number): void } }).chrisCut.seek(x), time);

beforeAll(async () => {
  dir = await freshDir("relink");
  const file = await makeSample(dir, { long: false });
  // A transcript of the raw footage, made while it was in media/.
  const old = path.join(dir, "media", "bruto.mp4");
  const st = await stat(old);
  const folder = path.join(dir, CACHE_DIR, folderName("transcripts"));
  await mkdir(folder, { recursive: true });
  const transcript = { assetId: "bruto", language: "pt", duration: 4, model: "test", createdAt: "2026-01-01T00:00:00Z", contentKey: mediaKey({ path: old, size: st.size, mtimeMs: st.mtimeMs }), words: [{ id: 0, text: "Olá.", start: 0.1, end: 0.5, type: "word" }] };
  await writeFile(path.join(folder, "bruto.json"), JSON.stringify({ transcript, analysis: null }));
  // The person tidied the disk: two files went to another folder.
  await mkdir(path.join(dir, "moved"));
  for (const f of ["bruto.mp4", "logo.png"]) await rename(path.join(dir, "media", f), path.join(dir, "moved", f));
  srv = await startServer({ projectFile: file, port: 0, log: false, renderHyperframes: false });
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await page.goto(srv.url);
  await page.waitForSelector(".tl-clip");
}, 120_000);
afterAll(async () => {
  await browser?.close();
  await srv?.close();
});

describe("which missing clip the preview speaks of", () => {
  const p = {
    tracks: [{ id: "v1" }, { id: "v2", hidden: false }, { id: "a1" }],
    assets: [{ id: "gone", type: "video", path: "x/gone.mp4" }, { id: "here", type: "video", path: "x/here.mp4" }, { id: "logo", type: "image", path: "x/logo.png" }, { id: "song", type: "audio", path: "x/song.mp3" }],
    clips: [
      { id: "c1", asset: "gone", track: "v1", start: 0, in: 0, out: 4 },
      { id: "c2", asset: "here", track: "v2", start: 2, in: 0, out: 2 },
      { id: "c3", asset: "logo", track: "v2", start: 6, duration: 2 },
      { id: "c4", asset: "song", track: "a1", start: 0, in: 0, out: 10 },
    ],
  } as unknown as Project;
  it("the top one at that time; alone when nothing else is on screen; never a sound", () => {
    expect(missingAt(p, [], 1)).toBeNull();
    expect(missingAt(p, ["gone", "song"], 1)).toMatchObject({ clip: { id: "c1" }, alone: true });
    expect(missingAt(p, ["gone", "song"], 3)).toMatchObject({ clip: { id: "c1" }, alone: false });
    expect(missingAt(p, ["gone", "song"], 5)).toBeNull();
    expect(missingAt(p, ["logo", "gone"], 7)).toMatchObject({ clip: { id: "c3" }, alone: true });
    expect(missingAt(p, ["song"], 1)).toBeNull();
    // A hidden track shows nothing, so nothing is said of it.
    const hidden = { ...p, tracks: p.tracks.map((tr) => (tr.id === "v1" ? { ...tr, hidden: true } : tr)) } as Project;
    expect(missingAt(hidden, ["gone"], 1)).toBeNull();
  });
});

describe("a file that left its place", () => {
  it("is red in the library and on the timeline, each with the way to find it", async () => {
    expect((await snap()).missing.sort()).toEqual(["bruto", "logo"]);
    await expect.poll(() => page.locator(".lib-item.missing").count()).toBe(2);
    // The message names the files as the person knows them (their names on disk), not the project's ids.
    const said = (await page.locator("#message .message-text").textContent()) ?? "";
    expect(said).toContain(t("main.missingFiles", { missing: "" }).trim());
    expect(said).toContain("bruto.mp4");
    expect(said).toContain("logo.png");
    const item = page.locator(".lib-item.missing", { hasText: "bruto" });
    expect(await item.locator('[data-act="locate"]').getAttribute("data-tip")).toBe(t("relink.locate"));
    expect(await item.locator(".meta").textContent()).toContain(t("library.missing"));
    // The files that are there have no such button.
    expect(await page.locator('.lib-item:not(.missing) [data-act="locate"]').count()).toBe(0);
    for (const id of ["c1", "c2", "logo1"]) {
      const clip = page.locator(`.tl-clip[data-clip="${id}"]`);
      expect(await clip.getAttribute("class")).toContain("missing");
      expect(await clip.locator('[data-act="locate"]').count()).toBe(1);
      expect(await clip.getAttribute("title")).toContain(t("relink.notFound"));
    }
    expect(await page.locator('.tl-clip[data-clip="c3"] [data-act="locate"]').count()).toBe(0);
    // The clip's menu has it too, first.
    await page.locator('.tl-clip[data-clip="c1"]').click({ button: "right", position: { x: 12, y: 6 } });
    expect(await page.locator(".ctx-menu [role=menuitem]").first().textContent()).toContain(t("relink.locate"));
    await page.keyboard.press("Escape");
  });

  it("the preview says so where the picture would be: the whole frame alone, a strip over other pictures", async () => {
    await seek(0.2);
    const card = page.locator("#viewport .missing-card");
    await expect.poll(() => card.isVisible()).toBe(true);
    expect(await card.textContent()).toContain(t("relink.notFound"));
    // The logo is on top of the raw footage, both missing, nothing else on screen.
    expect(await card.locator(".missing-name").textContent()).toBe("logo.png");
    expect(await card.getAttribute("class")).not.toContain("strip");
    const view = (await page.locator("#viewport").boundingBox())!;
    const box = (await card.boundingBox())!;
    expect(box.width).toBeCloseTo(view.width, 0);
    expect(box.height).toBeCloseTo(view.height, 0);
    // With the b-roll on screen: a strip, so it stays in view.
    await seek(1.5);
    await expect.poll(() => card.getAttribute("class")).toContain("strip");
    expect((await card.boundingBox())!.height).toBeLessThan(view.height / 4);
  });

  it("the server refuses what cannot be the file", async () => {
    expect((await relink("nope", path.join(dir, "moved", "bruto.mp4"))).status).toBe(404);
    const gone = await relink("bruto", path.join(dir, "moved", "nothing.mp4"));
    expect(gone.status).toBe(400);
    const kind = await relink("bruto", path.join(dir, "media", "legenda.srt"));
    expect(kind.status).toBe(400);
    // A picture is not the video that is missing.
    const wrong = await relink("bruto", path.join(dir, "moved", "logo.png"));
    expect(wrong.status).toBe(400);
    expect(((await wrong.json()) as { error: string }).error).toBe(t("server.relinkKind", { name: "logo.png", is: "image", was: "video" }));
    expect((await snap()).missing.sort()).toEqual(["bruto", "logo"]);
  });

  it("Locate file…: the chosen file is linked, and the other missing one of that folder with it", async () => {
    await seek(0.2);
    await page.locator('#viewport .missing-card [data-act="locate"]').click();
    await page.locator(".fs-row.dir", { hasText: "moved" }).click();
    await page.locator(".fs-row.file", { hasText: "logo.png" }).click();
    await page.locator(".fsdlg button", { hasText: t("relink.ok") }).last().click();
    await expect.poll(async () => (await snap()).missing).toEqual([]);
    const s = await snap();
    expect(s.project.assets.find((a) => a.id === "logo")!.path).toBe("moved/logo.png");
    expect(s.project.assets.find((a) => a.id === "bruto")!.path).toBe("moved/bruto.mp4");
    expect(s.media.bruto).toMatchObject({ kind: "video" });
    // Nothing is red any more, and the person is told both came back.
    await expect.poll(() => page.locator(".lib-item.missing").count()).toBe(0);
    await expect.poll(() => page.locator(".tl-clip.missing").count()).toBe(0);
    await expect.poll(() => page.locator("#viewport .missing-card").isVisible()).toBe(false);
    expect(await page.locator("#message").textContent()).toContain(tn("relink.done", 2));
    expect(await page.locator('[data-act="locate"]').count()).toBe(0);
  });

  it("the transcript made before the file moved still counts", async () => {
    const r = await fetch(srv.url + "/api/transcripts/bruto");
    expect(r.status).toBe(200);
    expect(((await r.json()) as { transcript: { words: { text: string }[] } }).transcript.words[0]!.text).toBe("Olá.");
  });
});

describe("a file that goes away while the editor is open", () => {
  let one: RunningServer;
  let home: string;
  const jobEnd = async (id: string) => {
    let job: JobSummary | undefined;
    await expect.poll(async () => (job = ((await (await fetch(one.url + "/api/jobs")).json()) as JobSummary[]).find((j) => j.id === id))?.status, { timeout: 120_000 }).toMatch(/done|error/);
    return job!;
  };
  const draft = async () => jobEnd(((await (await fetch(one.url + "/api/render", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ draft: true, range: { start: 0, end: 0.5 } }) })).json()) as JobSummary).id);

  beforeAll(async () => {
    home = await freshDir("relink-gone");
    const file = await makeSample(home, { long: false });
    // An old file of the library that no clip plays any more.
    const project = JSON.parse(await readFile(file, "utf8")) as Project;
    project.clips = project.clips.filter((c) => c.asset !== "logo");
    await writeFile(file, JSON.stringify(project));
    one = await startServer({ projectFile: file, port: 0, log: false, renderHyperframes: false });
  }, 120_000);
  afterAll(() => one?.close());

  it("one that no clip plays never stops a render", async () => {
    await rename(path.join(home, "media", "logo.png"), path.join(home, "media", "logo-old.png"));
    const job = await draft();
    expect(job.error ?? "").toBe("");
    expect(job.status).toBe("done");
  });

  it("one on the timeline: the render says which file in plain words, and the editor shows it missing", async () => {
    expect((await (await fetch(one.url + "/api/project")).json() as ProjectSnapshot).missing).not.toContain("broll");
    const gone = path.join(home, "media", "broll.mp4");
    await rename(gone, path.join(home, "media", "broll-renamed.mp4"));
    const job = await draft();
    expect(job.status).toBe("error");
    expect(job.error).toBe(t("library.missingFile", { name: "broll.mp4", path: gone }));
    // Red in the library, on the timeline and in the preview, each with "Locate file…".
    await expect.poll(async () => ((await (await fetch(one.url + "/api/project")).json()) as ProjectSnapshot).missing).toContain("broll");
  });
});
