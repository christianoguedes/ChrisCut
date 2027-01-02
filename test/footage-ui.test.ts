/**
 * Footage search in the editor, driven in headless Chrome: the activity mark of
 * the background work (appears while indexing, says why it holds, a click
 * pauses and resumes), the timeline's search field (button and Ctrl+F, hits
 * with pictures, Enter moves the playhead, selects the clip and puts the search away, the other
 * places of a moment, what is said, weak hits, the line that says how much was
 * looked at, the two scopes), the media window (from a hit that is not in the
 * edit, from the library's menu and a double click: a hit seeks, the visual
 * log's scenes, a range added to the timeline as one undo), the Settings line
 * and switch, and, on a server WITHOUT the model, the offer to download it
 * (a fake model server that holds at half: pause, resume) while what is said
 * is still found.
 *
 * A FAKE embedder stands in for SigLIP 2 (a picture's vector is its mean
 * colour, a query's vector is the colour it names) and the visual log is
 * described by a scripted runtime: never a real model or assistant.
 *
 * FOOTAGE_UI_SHOTS=<folder> also writes screenshots of the main states there.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHash, randomBytes } from "node:crypto";
import { copyFile, mkdir, writeFile } from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { chromium, type Browser, type Locator, type Page } from "playwright";
import { runFfmpeg } from "../src/core/ffmpeg.js";
import { folderName } from "../src/core/folder-names.js";
import { CACHE_DIR } from "../src/core/proxy.js";
import type { VisualLog } from "../src/core/visual-log.js";
import { t, tn } from "../src/i18n/index.js";
import type { Project } from "../src/schema/project.js";
import type { FootageEmbedder } from "../src/server/footage-index.js";
import { FOOTAGE_MODEL, type FootageModelSpec } from "../src/server/footage-model.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import { UserSettings } from "../src/server/settings.js";
import type { BackgroundState, FootageModelStatus, FootageSearchRequest, FootageSearchResponse, FootageState, ProjectSnapshot, SettingsView } from "../src/server/types.js";
import type { VisionQuery } from "../src/server/visual-log-ai.js";
import { freshDir } from "./helpers.js";

// ---------------------------------------------------------------------------
// The fake embedder (as in footage.test.ts): colours in, colours out.

const COLOURS: Record<string, [number, number, number]> = { red: [1, 0, 0], green: [0, 1, 0], blue: [0, 0, 1], yellow: [1, 1, 0], white: [1, 1, 1], magenta: [1, 0, 1] };
const vector = ([r, g, b]: number[], scale = 1) => [r - 0.5, g - 0.5, b - 0.5, 0.02].map((x) => x * scale);
/** How slow the fake is now (ms per batch): slow while the activity mark is looked at. */
const mode = { slowMs: 0 };
function fakeEmbedder(): FootageEmbedder {
  return {
    dim: 4,
    async images(rgb, count) {
      if (mode.slowMs) await new Promise((r) => setTimeout(r, mode.slowMs));
      const out = new Float32Array(count * 4);
      for (let f = 0; f < count; f++) {
        const sum = [0, 0, 0];
        let n = 0;
        for (let p = f * 256 * 256 * 3; p < (f + 1) * 256 * 256 * 3; p += 3 * 97, n++) for (let c = 0; c < 3; c++) sum[c] += rgb[p + c];
        out.set(vector(sum.map((s) => s / n / 255), 7), f * 4);
      }
      return out;
    },
    async text(q) {
      const word = Object.keys(COLOURS).find((k) => q.toLowerCase().includes(k));
      // A query that names no colour points away from every picture alike.
      return Float32Array.from(word ? vector(COLOURS[word], 3) : [0.01, 0.02, -0.01, 1]);
    },
  };
}

/** The scripted assistant of the visual log: a caption per scene it is shown. */
const vision: VisionQuery = ({ prompt }) =>
  (async function* () {
    let text = "";
    for await (const m of prompt) text = (m.message.content as { type: string; text?: string }[]).find((b) => b.type === "text")?.text ?? "";
    yield { type: "system", subtype: "init", session_id: "v1" } as unknown as SDKMessage;
    const scenes = [...text.matchAll(/^(\d+): [\d.]+–[\d.]+ s/gm)].map((x) => ({ index: Number(x[1]), caption: `Fake caption of scene ${x[1]}.` }));
    const answer = { scenes, ...(text.includes('Also write "summary"') ? { summary: "A fake summary." } : {}) };
    yield { type: "result", subtype: "success", is_error: false, result: "", structured_output: answer, session_id: "v1" } as unknown as SDKMessage;
  })();

// ---------------------------------------------------------------------------
// A fake model server (as in footage-model.test.ts): under /slow the first request of the text tower
// stops halfway and waits to be paused; the resume (a Range request) goes to the end.

const FILES: Record<string, Buffer> = {
  "/tokenizer.model": randomBytes(8 * 1024),
  "/onnx/vision_model_fp16.onnx": randomBytes(96 * 1024),
  "/onnx/text_model_fp16.onnx": randomBytes(192 * 1024),
};
const TOTAL = Object.values(FILES).reduce((n, b) => n + b.length, 0);
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
let modelSrv: http.Server;
let modelUrl = "";
function startModelServer(): Promise<void> {
  modelSrv = http.createServer((req, res) => {
    const name = (req.url ?? "").replace(/^\/slow/, "");
    const file = FILES[name];
    if (!file) return void res.writeHead(404).end();
    const m = /^bytes=(\d+)-$/.exec(req.headers.range ?? "");
    const from = m ? Number(m[1]) : 0;
    if (from >= file.length) return void res.writeHead(416).end();
    const body = file.subarray(from);
    res.writeHead(m ? 206 : 200, {
      "content-type": "application/octet-stream",
      "content-length": String(body.length),
      ...(m ? { "content-range": `bytes ${from}-${file.length - 1}/${file.length}` } : {}),
    });
    const hold = name.includes("text_model");
    const chunk = hold ? 4096 : 32 * 1024;
    let at = 0;
    const tick = () => {
      if (res.destroyed) return;
      if (at >= body.length) return void res.end();
      if (hold && !m && at >= file.length / 2) return void setTimeout(tick, 25);
      res.write(body.subarray(at, at + chunk));
      at += chunk;
      setTimeout(tick, hold ? 25 : 5);
    };
    tick();
  });
  return new Promise((r) => modelSrv.listen(0, "127.0.0.1", () => ((modelUrl = `http://127.0.0.1:${(modelSrv.address() as AddressInfo).port}`), r())));
}
const slowSpec = (): FootageModelSpec => ({
  name: "siglip_test",
  base: `${modelUrl}/slow/`,
  files: [
    { part: "tokenizer", path: "tokenizer.model", size: FILES["/tokenizer.model"].length, sha256: sha(FILES["/tokenizer.model"]) },
    { part: "vision", path: "onnx/vision_model_fp16.onnx", size: FILES["/onnx/vision_model_fp16.onnx"].length, sha256: sha(FILES["/onnx/vision_model_fp16.onnx"]) },
    { part: "text", path: "onnx/text_model_fp16.onnx", size: FILES["/onnx/text_model_fp16.onnx"].length, sha256: sha(FILES["/onnx/text_model_fp16.onnx"]) },
  ],
});

// ---------------------------------------------------------------------------
// The project

let dir: string;
let sources: string;
let modelDir: string;
let browser: Browser;
const errors: string[] = [];

const WORDS = ["today", "we", "talk", "about", "the", "purple", "elephant", "in", "the", "room"];

/**
 * shots.mp4 (12 s): red 0–3, green 3–6, blue 6–9, green 9–12.
 * long.mp4 (20 s): white 0–10, yellow 10–20; its transcript says "purple elephant" at 8.5 s.
 * photo.png: magenta, only in the library.
 * On the timeline: shots 2–8 at 10 s (c1) and 3–5 at 20 s (c2), long 5–15 at 30 s (c3).
 */
async function makeProject(name: string): Promise<string> {
  const root = path.join(dir, name);
  await mkdir(path.join(root, "media"), { recursive: true });
  for (const f of ["shots.mp4", "long.mp4", "photo.png"]) await copyFile(path.join(sources, f), path.join(root, "media", f));
  const cache = path.join(root, CACHE_DIR, folderName("transcripts"));
  await mkdir(cache, { recursive: true });
  await writeFile(
    path.join(cache, "long.json"),
    JSON.stringify({
      transcript: { assetId: "long", language: "en", duration: 20, model: "test", createdAt: "2026-01-01T00:00:00Z", words: WORDS.map((text, i) => ({ id: i, text, start: 6 + i * 0.5, end: 6.4 + i * 0.5, type: "word" })) },
      analysis: null,
    }),
  );
  const file = path.join(root, `${name}.chris`);
  await writeFile(
    file,
    JSON.stringify({
      format: { aspect: "16:9", width: 320, height: 180, fps: 30 },
      assets: [
        { id: "long", type: "video", path: "media/long.mp4", name: "long.mp4" },
        { id: "shots", type: "video", path: "media/shots.mp4", name: "shots.mp4" },
        { id: "photo", type: "image", path: "media/photo.png", name: "photo.png" },
      ],
      tracks: [{ id: "v1" }],
      clips: [
        { id: "c1", asset: "shots", track: "v1", start: 10, in: 2, out: 8 },
        { id: "c2", asset: "shots", track: "v1", start: 20, in: 3, out: 5 },
        { id: "c3", asset: "long", track: "v1", start: 30, in: 5, out: 15 },
      ],
    }),
  );
  return file;
}

interface Running {
  srv: RunningServer;
  page: Page;
}

async function start(name: string, model: "ready" | "download"): Promise<Running> {
  const file = await makeProject(name);
  // Own settings: nothing saved here reaches another test file. The visual log is only made when asked for.
  const settings = await new UserSettings(path.join(dir, name, "user", "settings.json")).load();
  await settings.update({ visualLogAuto: false });
  const srv = await startServer({
    projectFile: file,
    port: 0,
    log: false,
    settings,
    renderHyperframes: false,
    encoderProbe: async () => false,
    visualLog: { query: vision, settleMs: 150 },
    agentAuthStatus: async () => ({ loggedIn: true, authMethod: "claude.ai" }),
    agents: { dir: path.join(dir, name, "agentes"), searchSystem: false, env: {}, home: path.join(dir, name, "home") },
    footageModel: model === "ready" ? { override: () => modelDir } : { spec: slowSpec(), fetch: (url, init) => fetch(url, init), override: () => null },
    footageEmbedder: () => fakeEmbedder(),
    footageTuning: { batch: 2, saveEvery: 1 },
  });
  return { srv, page: null as unknown as Page };
}

async function openPage(r: Running): Promise<void> {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(() => {
    localStorage.setItem("chrisCut.chatOpen", "0");
    // The meaning and screen text models' offers have their own tests (meaning-ui, screen-text-ui): only the pictures' one here.
    localStorage.setItem("chrisCut.meaningOfferDismissed", "1");
    localStorage.setItem("chrisCut.screenTextOfferDismissed", "1");
  });
  await page.goto(r.srv.url);
  await page.waitForFunction(() => window.chrisCut?.state().clips === 3, null, { timeout: 90_000 });
  await page.waitForFunction(() => document.querySelectorAll("#library .lib-item:not(.missing)").length === 3, null, { timeout: 90_000 });
  r.page = page;
}

const call = async <T,>(r: Running, method: string, url: string, body?: unknown): Promise<T> => {
  const res = await fetch(r.srv.url + url, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  return (await res.json()) as T;
};
const search = (r: Running, body: FootageSearchRequest) => call<FootageSearchResponse>(r, "POST", "/api/footage/search", { limit: 12, ...body });
const lane = (r: Running) => call<BackgroundState>(r, "GET", "/api/background");
const editor = (r: Running) => r.page.evaluate(() => ({ ...window.chrisCut.state(), project: window.chrisCut.store.project }) as { time: number; selection: unknown; project: Project });
const clock = (s: number) => `${Math.floor(Math.floor(s + 1e-6) / 60)}:${String(Math.floor(s + 1e-6) % 60).padStart(2, "0")}`;
const item = (r: Running, name: string): Locator => r.page.locator("#library .lib-item", { has: r.page.locator(".name", { hasText: new RegExp(`^${name.replace(".", "\\.")}$`) }) });
const menuLabels = (r: Running) => r.page.locator(".ctx-menu .ctx-item .ctx-label").allTextContents();
const shot = async (r: Running, name: string) => {
  if (process.env.FOOTAGE_UI_SHOTS) await r.page.screenshot({ path: path.join(process.env.FOOTAGE_UI_SHOTS, `${name}.png`) });
};

/** Types a query in the timeline's field (always open) and waits for its answer to be on show. */
async function ask(r: Running, q: string): Promise<Locator> {
  const { page } = r;
  await page.locator(".tl-toolbar .fq-input").fill(q);
  const drop = page.locator(`.fq-drop[data-q="${q}"]`);
  await drop.waitFor({ state: "visible" });
  return drop;
}
const scopeOf = (r: Running) => r.page.locator('[data-act="footage-scope"]').getAttribute("data-scope");
async function setScope(r: Running, scope: "timeline" | "library"): Promise<void> {
  if ((await scopeOf(r)) !== scope) await r.page.click('[data-act="footage-scope"]');
  expect(await scopeOf(r)).toBe(scope);
}
/** Puts the search away (Esc in the field): the list goes, the keys go back to the timeline. */
const closeSearch = async (r: Running) => {
  const input = r.page.locator(".tl-toolbar .fq-input");
  if (!(await r.page.locator(".fq-drop").isVisible()) && !(await input.evaluate((el) => el === document.activeElement))) return;
  await input.press("Escape");
  await expect.poll(() => r.page.locator(".fq-drop").isVisible()).toBe(false);
};
/** The media window's state: the player's time and the range, as the dialog says them. */
const mediaWindow = (r: Running) => r.page.locator("dialog.mw-dlg[open]");
const mwTime = async (r: Running) => Number(await mediaWindow(r).getAttribute("data-time"));
const mwRange = async (r: Running) => ((await mediaWindow(r).getAttribute("data-range")) ?? "").split("-").map(Number);

beforeAll(async () => {
  dir = await freshDir("footage-ui");
  sources = path.join(dir, "sources");
  await mkdir(sources, { recursive: true });
  if (process.env.FOOTAGE_UI_SHOTS) await mkdir(process.env.FOOTAGE_UI_SHOTS, { recursive: true });
  const box = (from: number, colour: string) => `drawbox=enable='gte(t,${from})':x=0:y=0:w=iw:h=ih:color=${colour}:t=fill`;
  await runFfmpeg([
    "-f", "lavfi", "-i", `color=c=0xff0000:s=320x180:r=30:d=12,${box(3, "0x00ff00")},${box(6, "0x0000ff")},${box(9, "0x00ff00")}`,
    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", path.join(sources, "shots.mp4"),
  ]);
  await runFfmpeg([
    "-f", "lavfi", "-i", `color=c=0xffffff:s=320x180:r=30:d=20,${box(10, "0xffff00")}`,
    "-f", "lavfi", "-i", "sine=f=330:d=20:sample_rate=48000",
    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", path.join(sources, "long.mp4"),
  ]);
  await runFfmpeg(["-f", "lavfi", "-i", "color=c=0xff00ff:s=200x300", "-frames:v", "1", path.join(sources, "photo.png")]);
  modelDir = path.join(dir, "model");
  await mkdir(modelDir, { recursive: true });
  for (const f of FOOTAGE_MODEL.files) await writeFile(path.join(modelDir, path.basename(f.path)), "not a model");
  await startModelServer();
  browser = await chromium.launch();
}, 180_000);

afterAll(async () => {
  await browser?.close();
  modelSrv?.close();
});

// ---------------------------------------------------------------------------

describe("with the model", () => {
  let r: Running;
  const mark = () => r.page.locator('.bar [data-act="background"]');
  const ready = async () => Object.values((await call<FootageState>(r, "GET", "/api/footage")).files).filter((f) => f.state === "ready").length;

  beforeAll(async () => {
    // The index is slow and the lane paused before the page opens: the mark has something to show.
    mode.slowMs = 400;
    r = await start("ready", "ready");
    expect((await call<BackgroundState>(r, "POST", "/api/background", { paused: true })).paused).toBe(true);
    await openPage(r);
  }, 240_000);
  afterAll(async () => {
    mode.slowMs = 0;
    await r?.page?.close();
    await r?.srv.close();
  });

  it("the activity mark shows the paused background work and says why it holds; a click resumes, another pauses", async () => {
    const { page } = r;
    await mark().waitFor({ state: "visible" });
    expect(await mark().getAttribute("data-state")).toBe("held");
    expect(await mark().getAttribute("data-hold")).toBe("user");
    let tip = (await mark().getAttribute("data-tip")) ?? "";
    expect(tip.split("\n")[0]).toBe(t("footageUi.bgTitle"));
    expect(tip).toContain(t("footageUi.bgHoldUser"));
    expect(tip).toContain(t("footageUi.bgResume"));
    // Nothing of it is written on the bar: the sentences are in the tooltip.
    expect((await mark().textContent())?.trim()).toBe("");
    await mark().hover();
    await expect.poll(() => page.locator(".tip.on").textContent()).toContain(t("footageUi.bgHoldUser"));
    await shot(r, "activity-mark-paused");

    // A click resumes: once the person's own jobs (the proxies) are over, the index runs, with its progress.
    await mark().click();
    await expect.poll(async () => (await lane(r)).paused).toBe(false);
    await expect.poll(() => mark().getAttribute("data-state"), { timeout: 90_000 }).toBe("working");
    await expect.poll(async () => (await mark().textContent())?.trim()).toMatch(/^\d+%$/);
    tip = (await mark().getAttribute("data-tip")) ?? "";
    const running = tip.split("\n")[1] ?? "";
    const label = /(shots|long)\.mp4/.exec(running)?.[0] ?? "";
    const pct = /(\d+)%/.exec(running)?.[1] ?? "";
    expect(running).toBe(t("footageUi.bgFootage", { label, pct }));
    expect(tip).toContain(t("footageUi.bgPause"));
    await shot(r, "activity-mark-working");

    // The search says the index is being made: the file, its % and a bar, under the results.
    const drop = await ask(r, "green");
    const prog = drop.locator(".fq-prog");
    await prog.waitFor({ state: "visible" });
    await expect.poll(async () => (await prog.locator(".fq-prog-text").textContent()) ?? "").toMatch(/(shots|long)\.mp4/);
    expect(await prog.getAttribute("role")).toBe("status");
    expect(await prog.locator(".fq-prog-bar > div").count()).toBe(1);
    await shot(r, "search-index-progress");
    await closeSearch(r);

    // Another click pauses it again.
    await mark().click();
    await expect.poll(async () => (await lane(r)).paused).toBe(true);
    await expect.poll(() => mark().getAttribute("data-hold")).toBe("user");
    expect(await mark().getAttribute("data-tip")).toContain(t("footageUi.bgHoldUser"));
    expect(await mark().getAttribute("aria-pressed")).toBe("true");

    // Resumed, the work ends and the mark goes away.
    mode.slowMs = 0;
    await mark().click();
    await expect.poll(ready, { timeout: 90_000 }).toBe(3);
    await expect.poll(() => mark().isVisible()).toBe(false);
  });

  it("the search field is always open: Ctrl+F puts the keys in it, Esc gives them back, × empties it", async () => {
    const { page } = r;
    const box = page.locator(".tl-toolbar .fq-box");
    const input = box.locator(".fq-input");
    const clear = box.locator('[data-act="footage-clear"]');
    const focused = () => page.evaluate(() => document.activeElement?.classList.contains("fq-input") ?? false);
    // At rest: the field is there, no button stands for it (an earlier test left a query in it: emptied first).
    await input.fill("");
    await input.press("Escape");
    await expect.poll(focused).toBe(false);
    expect(await box.isVisible()).toBe(true);
    expect(await page.locator('[data-act="footage-search"]').count()).toBe(0);
    expect(await input.getAttribute("placeholder")).toBe(t("footageUi.placeholder"));
    expect(await box.locator(".fq-lens").getAttribute("data-tip")).toBe(t("footageUi.searchTip"));
    expect(await box.locator(".fq-lens").getAttribute("data-key")).toBe("Ctrl+F");
    expect(await clear.isVisible()).toBe(false);
    // The green button stays the one with a name.
    expect(await page.locator('.tl-toolbar [data-act="auto-edit"]').isVisible()).toBe(true);
    // In a 1024 px wide window the whole toolbar is one line, the field in it, nothing cut off.
    const size = page.viewportSize()!;
    await page.setViewportSize({ width: 1024, height: size.height });
    await expect
      .poll(() =>
        page.evaluate(() => {
          const bar = document.querySelector(".tl-toolbar")!.getBoundingClientRect();
          const items = [...document.querySelectorAll(".tl-toolbar > *")].map((el) => el.getBoundingClientRect()).filter((b) => b.width > 0);
          const field = document.querySelector(".tl-toolbar .fq-box")!.getBoundingClientRect();
          return {
            oneLine: Math.max(...items.map((b) => b.top + b.height / 2)) - Math.min(...items.map((b) => b.top + b.height / 2)) < 6,
            inside: items.every((b) => b.left >= bar.left - 1 && b.right <= bar.right + 1),
            field: field.width >= 120 && field.right <= bar.right,
          };
        }),
      )
      .toEqual({ oneLine: true, inside: true, field: true });
    await page.setViewportSize(size);

    await page.keyboard.press("Control+f");
    await expect.poll(focused).toBe(true);
    // Typing there is not a shortcut of the editor.
    await page.keyboard.type("v c s");
    expect(await input.inputValue()).toBe("v c s");
    expect(await page.evaluate(() => document.querySelector(".tl-toolbar .tool-razor")?.classList.contains("on"))).toBe(false);
    expect(await clear.isVisible()).toBe(true);
    // Esc: the keys go back to the timeline; the field and its text stay.
    await page.keyboard.press("Escape");
    await expect.poll(focused).toBe(false);
    expect(await box.isVisible()).toBe(true);
    expect(await input.inputValue()).toBe("v c s");
    // ×: the text goes, the keys stay in the field.
    await clear.click();
    expect(await input.inputValue()).toBe("");
    expect(await clear.isVisible()).toBe(false);
    expect(await focused()).toBe(true);
    await page.keyboard.press("Escape");
    await expect.poll(focused).toBe(false);
    expect(await box.isVisible()).toBe(true);
    // The shortcuts panel lists it.
    await page.keyboard.press("?");
    await page.locator("dialog.shortcuts .sc-search").fill(t("footageUi.shortcut"));
    expect(await page.locator("dialog.shortcuts .sc-row .sc-what").allTextContents()).toContain(t("footageUi.shortcut"));
    await page.locator("dialog.shortcuts .x").click();
  });

  it("a query shows the hits with their picture, time and file; Enter moves the playhead there and selects the clip", async () => {
    const { page } = r;
    expect(await scopeOf(r)).toBe("timeline");
    const drop = await ask(r, "green");
    const res = await search(r, { q: "green", scope: "timeline" });
    expect(res.hits.length).toBeGreaterThan(0);
    const [first] = res.hits;
    expect(first).toMatchObject({ asset: "shots", source: "visual" });
    const places = first.timeline!;
    expect(places[0].clip).toBe("c1");

    const rows = drop.locator(".fq-hit");
    expect(await rows.count()).toBe(res.hits.length);
    const row = rows.first();
    expect(await row.getAttribute("data-asset")).toBe("shots");
    expect(await row.locator(".fq-time").textContent()).toBe(clock(places[0].time));
    expect(await row.locator(".fq-file").textContent()).toBe("shots.mp4");
    expect(await row.locator(".fq-ftime").textContent()).toBe(clock(first.peak));
    // Its picture is the file at that moment.
    await expect.poll(() => row.locator(".fq-thumb img").evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth)).toBeGreaterThan(0);
    expect(await row.locator(".fq-thumb img").getAttribute("src")).toBe(`/api/footage/thumb/shots?t=${first.peak}`);
    // How it was found: an icon, the sentence in its tooltip.
    expect(await row.locator(".fq-how").getAttribute("data-how")).toBe("visual");
    expect(await row.locator(".fq-how").getAttribute("data-tip")).toBe(t("footageUi.byVisual"));
    expect(await row.textContent()).not.toContain(t("footageUi.byVisual"));
    // One quiet line: how much was looked at.
    expect(res.looked).toMatchObject({ files: 2, indexed: 2 });
    expect(await drop.locator(".fq-foot").textContent()).toBe(tn("footageUi.looked", 2, { indexed: 2 }));
    // The model is there: nothing is offered.
    expect(await drop.locator(".fq-offer:visible").count()).toBe(0);
    await shot(r, "search-hits");

    // The first hit is the one Enter takes.
    expect(await row.evaluate((el) => el.classList.contains("on"))).toBe(true);
    await page.keyboard.press("Enter");
    await expect.poll(async () => (await editor(r)).time).toBeCloseTo(places[0].time, 1);
    expect((await editor(r)).selection).toEqual({ kind: "clip", id: "c1" });
    // The person is there: the list goes away and the keys are the timeline's again; the field keeps the text.
    await expect.poll(() => drop.isVisible()).toBe(false);
    expect(await page.locator(".tl-toolbar .fq-box").isVisible()).toBe(true);
    expect(await page.locator(".tl-toolbar .fq-input").inputValue()).toBe("green");
    expect(await page.evaluate(() => document.activeElement?.classList.contains("fq-input"))).toBe(false);
    // Opened again it shows the same list, the query selected, the hit gone to marked.
    await page.keyboard.press("Control+f");
    await drop.waitFor({ state: "visible" });
    expect(await page.locator(".fq-input").inputValue()).toBe("green");
    expect(await page.locator(".fq-input").evaluate((el: HTMLInputElement) => el.selectionEnd! - el.selectionStart!)).toBe(5);
    expect(await row.evaluate((el) => el.classList.contains("went"))).toBe(true);

    // The same moment plays again in the second clip: its place is a chip on the hit.
    expect(places.length).toBe(2);
    const chip = row.locator(".fq-alt");
    expect(await chip.count()).toBe(1);
    expect(await chip.textContent()).toBe(clock(places[1].time));
    expect(await chip.getAttribute("data-tip")).toBe(t("footageUi.otherPlace", { time: clock(places[1].time) }));
    await chip.click();
    await expect.poll(async () => (await editor(r)).time).toBeCloseTo(places[1].time, 1);
    expect((await editor(r)).selection).toEqual({ kind: "clip", id: "c2" });
    await expect.poll(() => drop.isVisible()).toBe(false);

    // The arrows walk the list; Enter goes to the hit on show; a click too.
    if (res.hits.length > 1 && res.hits[1].timeline?.length) {
      await page.keyboard.press("Control+f");
      await drop.waitFor({ state: "visible" });
      await page.keyboard.press("ArrowDown");
      expect(await rows.nth(1).evaluate((el) => el.classList.contains("on"))).toBe(true);
      expect(await rows.first().evaluate((el) => el.classList.contains("on"))).toBe(false);
      await page.keyboard.press("Enter");
      await expect.poll(async () => (await editor(r)).time).toBeCloseTo(res.hits[1].timeline![0].time, 1);
      await expect.poll(() => drop.isVisible()).toBe(false);
      await page.keyboard.press("Control+f");
      await drop.waitFor({ state: "visible" });
      await page.keyboard.press("ArrowUp");
      expect(await rows.first().evaluate((el) => el.classList.contains("on"))).toBe(true);
    } else {
      await page.keyboard.press("Control+f");
      await drop.waitFor({ state: "visible" });
    }
    await row.click();
    await expect.poll(async () => (await editor(r)).time).toBeCloseTo(places[0].time, 1);
    expect((await editor(r)).selection).toEqual({ kind: "clip", id: "c1" });
    await expect.poll(() => drop.isVisible()).toBe(false);
    await closeSearch(r);
    expect(await page.locator(".fq-drop").count()).toBe(0);
  });

  it("what is said is found with its words; pictures that only might match are dimmed and say so", async () => {
    const { page } = r;
    const drop = await ask(r, "purple elephant");
    const res = await search(r, { q: "purple elephant", scope: "timeline" });
    expect(res.hits[0]).toMatchObject({ asset: "long", source: "speech", timeline: [{ clip: "c3", time: 33.5 }] });
    const rows = drop.locator(".fq-hit");
    expect(await rows.count()).toBe(res.hits.length);
    const said = rows.first();
    expect(await said.getAttribute("data-source")).toBe("speech");
    expect(await said.locator(".fq-time").textContent()).toBe("0:33");
    expect(await said.locator(".fq-file").textContent()).toBe("long.mp4");
    expect(await said.locator(".fq-text").textContent()).toBe(res.hits[0].text);
    expect(res.hits[0].text).toContain("purple elephant");
    expect(await said.locator(".fq-how").getAttribute("data-tip")).toBe(t("footageUi.bySpeech"));
    expect(await said.evaluate((el) => el.classList.contains("weak"))).toBe(false);

    const weak = res.hits.filter((h) => h.weak);
    expect(weak.length).toBeGreaterThan(0);
    expect(await drop.locator(".fq-hit.weak").count()).toBe(weak.length);
    const dim = drop.locator(".fq-hit.weak").first();
    expect(await dim.getAttribute("data-tip")).toBe(t("footageUi.weak"));
    expect(await dim.locator(".fq-how").getAttribute("data-tip")).toBe(`${t("footageUi.byVisual")}\n${t("footageUi.weak")}`);
    expect(Number(await dim.locator(".fq-what").evaluate((el) => getComputedStyle(el).opacity))).toBeLessThan(1);
    expect(await dim.textContent()).not.toContain(t("footageUi.weak"));
    await shot(r, "search-speech-and-weak");

    // A moment found by its picture and by what is said there: one row, one icon per way, each with its tooltip.
    const both = await ask(r, "yellow room");
    const two = both.locator('.fq-hit .fq-how[data-also="visual"]');
    await two.waitFor();
    expect(await both.locator(".fq-how[data-also]").count()).toBe(1);
    expect(await two.getAttribute("data-how")).toBe("speech");
    expect(await two.getAttribute("data-tip")).toBe(`${t("footageUi.bySpeech")}\n${t("footageUi.byVisual")}`);
    expect(await two.locator(".ii").evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.tip))).toEqual([t("footageUi.bySpeech"), t("footageUi.byVisual")]);

    // Enter asked for before the answer is there still goes to the first hit.
    await page.locator(".fq-input").fill("purple");
    await page.keyboard.press("Enter");
    await expect.poll(async () => (await editor(r)).time).toBeCloseTo(33.5, 1);
    expect((await editor(r)).selection).toEqual({ kind: "clip", id: "c3" });
    await closeSearch(r);
  });

  it("only weak hits: the list says nothing was found, and one line (or ↓) brings them; Enter never jumps to one", async () => {
    const { page } = r;
    const q = "xylophone";
    const res = await search(r, { q, scope: "timeline" });
    expect(res.hits.length).toBeGreaterThan(0);
    expect(res.hits.every((h) => h.weak)).toBe(true);
    const before = (await editor(r)).time;
    const drop = await ask(r, q);
    expect(await drop.locator(".fq-hit").count()).toBe(0);
    expect(await drop.locator(".fq-empty").textContent()).toBe(t("footageUi.none"));
    const more = drop.locator('[data-act="fq-weak"]');
    expect(await more.textContent()).toBe(tn("footageUi.weakMore", res.hits.length));
    await shot(r, "search-only-weak");
    // Enter does not go to a moment that is probably not it: it shows what there is.
    await page.keyboard.press("Enter");
    await expect.poll(() => drop.locator(".fq-hit.weak").count()).toBe(res.hits.length);
    expect(await drop.locator(".fq-empty").count()).toBe(0);
    expect((await editor(r)).time).toBe(before);
    expect(await drop.locator(".fq-hit.on").count()).toBe(1);
    // Asked for once: the same query keeps them on show (the index growing asks it again).
    await page.locator(".tl-toolbar .fq-input").fill("");
    await expect.poll(() => page.locator(".fq-drop").isVisible()).toBe(false);
    // Another query starts held back again, and its line brings them with a click.
    const other = await ask(r, "accordion");
    expect(await other.locator(".fq-hit").count()).toBe(0);
    await other.locator('[data-act="fq-weak"]').click();
    await expect.poll(() => other.locator(".fq-hit.weak").count()).toBeGreaterThan(0);
    // A real hit among weak ones: everything is listed as before.
    const mixed = await ask(r, "purple elephant");
    expect(await mixed.locator(".fq-hit:not(.weak)").count()).toBeGreaterThan(0);
    expect(await mixed.locator(".fq-hit.weak").count()).toBeGreaterThan(0);
    expect(await mixed.locator('[data-act="fq-weak"]').count()).toBe(0);
    await closeSearch(r);
  });

  it("the whole project can be searched: what is not in the edit comes apart and opens the media window at that moment", async () => {
    const { page } = r;
    await setScope(r, "library");
    expect(await page.locator('[data-act="footage-scope"]').getAttribute("data-tip")).toBe(t("footageUi.scopeLibrary"));
    const drop = await ask(r, "green");
    await expect.poll(() => drop.getAttribute("data-scope")).toBe("library");
    const res = await search(r, { q: "green", scope: "library" });
    const inEdit = res.hits.filter((h) => h.timeline?.length);
    const outside = res.hits.filter((h) => !h.timeline?.length);
    // The second green shot (9–12 s of the file) is not in the edit.
    const away = outside.find((h) => h.asset === "shots" && h.peak >= 9)!;
    expect(away).toBeTruthy();
    expect(inEdit.length).toBeGreaterThan(0);
    // One list, no headings, in the server's order.
    expect(await drop.locator(".fq-group").count()).toBe(0);
    expect(await drop.locator(".fq-hit").count()).toBe(res.hits.length);
    expect(await drop.locator(".fq-hit").evaluateAll((els) => els.map((el) => [(el as HTMLElement).dataset.asset, Number((el as HTMLElement).dataset.peak)]))).toEqual(res.hits.map((h) => [h.asset, h.peak]));
    // (Grouped, everything in the edit came first; now a hit outside it can come before one inside.)
    const at = res.hits.indexOf(away);
    expect(res.hits.slice(at + 1).some((h) => h.timeline?.length && h.score <= away.score)).toBe(true);
    expect(await drop.locator(".fq-hit.out").count()).toBe(outside.length);
    expect(await drop.locator(".fq-foot").textContent()).toBe(tn("footageUi.looked", res.looked.files, { indexed: res.looked.indexed }));
    const row = drop.locator(`.fq-hit.out[data-asset="shots"][data-peak="${away.peak}"]`);
    // The file's own time, since the moment has none in the edit.
    expect(await row.locator(".fq-time").textContent()).toBe(clock(away.peak));
    expect(await row.locator(".fq-time").getAttribute("data-tip")).toBe(t("footageUi.fileTime", { time: clock(away.peak) }));
    await shot(r, "search-library");

    const before = await editor(r);
    await row.click();
    const dlg = mediaWindow(r);
    await dlg.waitFor();
    expect(await dlg.getAttribute("data-asset")).toBe("shots");
    expect(await dlg.locator("h2").textContent()).toBe("shots.mp4");
    // The player is at the moment, the hit's range is ready to add, and the same query is asked of the file.
    await expect.poll(() => mwTime(r)).toBeCloseTo(away.peak, 2);
    expect(await mwRange(r)).toEqual([away.start, Math.max(away.end, away.start + 1)]);
    expect(await dlg.locator(".mw-range-label").textContent()).toBe(`${clock(away.start)} – ${clock(away.end)}`);
    expect(await dlg.locator(".mw-search .fq-input").inputValue()).toBe("green");
    await dlg.locator('.mw-hits[data-q="green"] .fq-hit').first().waitFor();
    // The playhead did not move.
    expect((await editor(r)).time).toBe(before.time);
    await shot(r, "media-window-from-hit");
    await page.keyboard.press("Escape");
    await expect.poll(() => page.locator("dialog.mw-dlg").count()).toBe(0);

    // The scope is remembered; back to the timeline for the next searches.
    expect(await page.evaluate(() => localStorage.getItem("chrisCut.footageScope"))).toBe("library");
    await setScope(r, "timeline");
    expect(await page.locator('[data-act="footage-scope"]').getAttribute("data-tip")).toBe(t("footageUi.scopeTimeline"));
    await closeSearch(r);
  });

  it("the media window opens from the library's menu: a hit seeks the player, and a range goes to the timeline as one undo", async () => {
    const { page } = r;
    await page.evaluate(() => window.chrisCut.seek(3));
    await item(r, "long.mp4").click({ button: "right" });
    expect(await menuLabels(r)).toEqual([t("footageUi.mediaMenu"), t("visualLog.menuMake")]);
    await page.locator(".ctx-menu .ctx-item", { hasText: t("footageUi.mediaMenu") }).click();
    const dlg = mediaWindow(r);
    await dlg.waitFor();
    expect(await dlg.getAttribute("data-asset")).toBe("long");
    expect(await dlg.locator("h2").textContent()).toBe("long.mp4");
    // Opened to search: the field has the keys, and one line says what to do (no log, no query yet).
    expect(await page.evaluate(() => document.activeElement?.classList.contains("fq-input"))).toBe(true);
    expect(await dlg.locator(".mw-empty").isVisible()).toBe(true);
    expect(await dlg.locator(".mw-empty").textContent()).toBe(t("footageUi.mediaEmpty"));
    expect(await mwRange(r)).toEqual([0]);
    expect(await dlg.locator('[data-act="media-add"]').getAttribute("data-tip")).toBe(t("footageUi.addTipWhole"));

    await dlg.locator(".mw-search .fq-input").fill("yellow");
    const res = await search(r, { q: "yellow", assets: ["long"], scope: "library" });
    const [hit] = res.hits;
    expect(hit).toMatchObject({ asset: "long", source: "visual", start: 9.5, end: 20 });
    const rows = dlg.locator('.mw-hits[data-q="yellow"] .fq-hit');
    await rows.first().waitFor();
    expect(await rows.count()).toBe(res.hits.length);
    expect(await dlg.locator(".mw-empty").isVisible()).toBe(false);
    expect(await rows.first().locator(".fq-time").textContent()).toBe("0:09 – 0:20");
    expect(await dlg.locator(".mw-ticks i").count()).toBe(res.hits.length);
    expect(await dlg.locator(".fq-foot").textContent()).toBe(tn("footageUi.looked", 1, { indexed: 1 }));

    // A click on the hit: the player goes there and the hit's range is proposed.
    await rows.first().click();
    await expect.poll(() => mwTime(r)).toBeCloseTo(hit.peak, 2);
    await expect.poll(() => dlg.locator("video").evaluate((v: HTMLVideoElement) => v.currentTime)).toBeCloseTo(hit.peak, 2);
    expect(await mwRange(r)).toEqual([9.5, 20]);

    // The range by hand: O two seconds after, I one second before (Shift + arrows step a second).
    await dlg.locator(".mw-scrub").focus();
    await page.keyboard.press("Shift+ArrowRight");
    await page.keyboard.press("Shift+ArrowRight");
    await page.keyboard.press("o");
    for (let i = 0; i < 3; i++) await page.keyboard.press("Shift+ArrowLeft");
    await page.keyboard.press("i");
    const [from, to] = await mwRange(r);
    expect(from).toBeCloseTo(hit.peak - 1, 2);
    expect(to).toBeCloseTo(hit.peak + 2, 2);
    expect(await dlg.locator(".mw-range").isVisible()).toBe(true);
    expect(await dlg.locator('[data-act="media-add"]').getAttribute("data-tip")).toBe(t("footageUi.addTip", { range: `${clock(from)} – ${clock(to)}` }));
    // The buttons do the same at the player's time.
    await page.keyboard.press("Shift+ArrowRight");
    await dlg.locator('[data-act="media-out"]').click();
    expect((await mwRange(r))[0]).toBe(from);
    expect((await mwRange(r))[1]).toBeCloseTo(from + 1, 2);
    await dlg.locator(".mw-scrub").focus();
    await page.keyboard.press("Shift+ArrowRight");
    await page.keyboard.press("Shift+ArrowRight");
    await dlg.locator('[data-act="media-out"]').click();
    expect(await mwRange(r)).toEqual([from, to]);
    // An end put before the start drops the start, and the other way round.
    await dlg.locator(".mw-scrub").focus();
    for (let i = 0; i < 4; i++) await page.keyboard.press("Shift+ArrowLeft");
    await dlg.locator('[data-act="media-out"]').click();
    expect((await mwRange(r))[0]).toBe(0);
    expect((await mwRange(r))[1]).toBeCloseTo(from - 1, 2);
    await dlg.locator(".mw-scrub").focus();
    await page.keyboard.press("Shift+ArrowRight");
    await dlg.locator('[data-act="media-in"]').click();
    for (let i = 0; i < 3; i++) await page.keyboard.press("Shift+ArrowRight");
    await dlg.locator('[data-act="media-out"]').click();
    expect(await mwRange(r)).toEqual([from, to]);
    await shot(r, "media-window");

    // "Add to timeline": that part of the file at the playhead (3 s), on the track that is free there.
    const before = (await editor(r)).project;
    await dlg.locator('[data-act="media-add"]').click();
    await expect.poll(() => page.locator("dialog.mw-dlg").count()).toBe(0);
    const after = await editor(r);
    expect(after.project.clips).toHaveLength(before.clips.length + 1);
    const clip = after.project.clips.find((c) => !before.clips.some((b) => b.id === c.id))!;
    expect(clip).toMatchObject({ asset: "long", track: "v1", start: 3 });
    expect(clip.in).toBeCloseTo(from, 3);
    expect(clip.out).toBeCloseTo(to, 3);
    expect(after.project.tracks).toHaveLength(1);
    expect(after.selection).toEqual({ kind: "clip", id: clip.id });
    // One undo takes it back.
    await page.evaluate(() => window.chrisCut.store.undo());
    expect((await editor(r)).project.clips.map((c) => c.id)).toEqual(before.clips.map((c) => c.id));
    expect(await page.evaluate(() => window.chrisCut.store.canUndo)).toBe(false);
  });

  it("a double click on a library item opens it too; the whole file goes on a new track when the top one is taken there", async () => {
    const { page } = r;
    // 12 s is inside the first clip: the only track is not free there.
    await page.evaluate(() => window.chrisCut.seek(12));
    await item(r, "shots.mp4").locator(".name").dblclick();
    const dlg = mediaWindow(r);
    await dlg.waitFor();
    expect(await dlg.getAttribute("data-asset")).toBe("shots");
    // Space plays and pauses (outside the field). A press on an empty spot leaves the keys in the window,
    // not in the editor behind it.
    await dlg.locator("h2").click();
    expect(await page.evaluate(() => document.activeElement?.classList.contains("mw-dlg"))).toBe(true);
    await page.keyboard.press(" ");
    await expect.poll(() => dlg.locator("video").evaluate((v: HTMLVideoElement) => !v.paused)).toBe(true);
    expect(await page.evaluate(() => window.chrisCut.state().playing)).toBe(false);
    await expect.poll(() => dlg.locator('[data-act="media-play"]').getAttribute("data-icon")).toBe("pause");
    await page.keyboard.press(" ");
    await expect.poll(() => dlg.locator("video").evaluate((v: HTMLVideoElement) => v.paused)).toBe(true);
    // A range, then back to the whole file.
    await page.keyboard.press("i");
    expect(await dlg.locator('[data-act="media-whole"]').isVisible()).toBe(true);
    await dlg.locator('[data-act="media-whole"]').click();
    expect(await mwRange(r)).toEqual([0]);
    expect(await dlg.locator('[data-act="media-whole"]').isVisible()).toBe(false);

    const before = (await editor(r)).project;
    await dlg.locator('[data-act="media-add"]').click();
    await expect.poll(() => page.locator("dialog.mw-dlg").count()).toBe(0);
    const after = (await editor(r)).project;
    expect(after.tracks).toHaveLength(2);
    const clip = after.clips.find((c) => !before.clips.some((b) => b.id === c.id))!;
    expect(clip).toMatchObject({ asset: "shots", track: after.tracks[1].id, start: 12, in: 0, out: 12 });
    // The new track and its clip are one step.
    await page.evaluate(() => window.chrisCut.store.undo());
    const back = (await editor(r)).project;
    expect(back.tracks).toHaveLength(1);
    expect(back.clips).toHaveLength(before.clips.length);

    // A photo opens the same way.
    await item(r, "photo.png").click({ button: "right" });
    expect(await menuLabels(r)).toEqual([t("footageUi.mediaMenu"), t("visualLog.menuMake")]);
    await page.keyboard.press("Escape");
  });

  it("the visual log is searched too, and its scenes are in the media window: a click seeks", async () => {
    const { page } = r;
    await call(r, "POST", "/api/visual-log/shots", {});
    await expect.poll(async () => (await call<ProjectSnapshot>(r, "GET", "/api/project")).visualLog?.shots?.state, { timeout: 90_000 }).toBe("ready");
    const log = await call<VisualLog>(r, "GET", "/api/visual-log/shots");
    expect(log.scenes.length).toBeGreaterThan(1);

    const drop = await ask(r, "fake caption");
    const res = await search(r, { q: "fake caption", scope: "timeline" });
    const described = res.hits.filter((h) => h.source === "log");
    expect(described.length).toBeGreaterThan(0);
    // Searched in the timeline, a described scene is in the edit even when its first seconds were trimmed (the first
    // scene starts at 0, the clips play the file from 2 s): it is shown at a frame the clips play, the one of the scene
    // that looks most like the query, and the picture hits inside it are not listed again.
    expect(described.some((h) => h.start < 2)).toBe(true);
    for (const h of described) {
      expect(h.timeline?.length, h.text).toBeGreaterThan(0);
      expect(h.peak, h.text).toBeGreaterThanOrEqual(Math.max(2, h.start));
      expect(h.peak, h.text).toBeLessThanOrEqual(h.end);
      expect(typeof h.similarity, h.text).toBe("number");
    }
    expect(res.hits.filter((v) => v.source === "visual" && described.some((d) => d.asset === v.asset && v.peak >= d.start && v.peak <= d.end))).toEqual([]);
    expect(await drop.locator('.fq-hit[data-source="log"].out').count()).toBe(0);
    const row = drop.locator('.fq-hit[data-source="log"]').first();
    expect(await drop.locator('.fq-hit[data-source="log"]').count()).toBe(described.length);
    // (The same hits; the order of equal ones is not asserted.)
    expect((await drop.locator('.fq-hit[data-source="log"] .fq-text').allTextContents()).sort()).toEqual(described.map((h) => h.text).sort());
    expect(await row.locator(".fq-how").getAttribute("data-tip")).toBe(t("footageUi.byLog"));
    await closeSearch(r);

    // The media window lists the scenes (the menu now also opens the log itself).
    await item(r, "shots.mp4").click({ button: "right" });
    expect(await menuLabels(r)).toEqual([t("footageUi.mediaMenu"), t("visualLog.menuOpen"), t("visualLog.menuRedo")]);
    await page.locator(".ctx-menu .ctx-item", { hasText: t("footageUi.mediaMenu") }).click();
    const dlg = mediaWindow(r);
    await dlg.waitFor();
    const scenes = dlg.locator(".mw-scene");
    await expect.poll(() => scenes.count()).toBe(log.scenes.length);
    expect(await dlg.locator(".mw-scenes .fq-group").textContent()).toBe(t("visualLog.title"));
    expect(await scenes.locator(".mw-scene-text").allTextContents()).toEqual(log.scenes.map((s) => s.caption));
    expect(await scenes.locator(".mw-scene-time").allTextContents()).toEqual(log.scenes.map((s) => clock(s.start)));
    expect(await dlg.locator(".mw-empty").isVisible()).toBe(false);
    const last = log.scenes[log.scenes.length - 1];
    await scenes.last().click();
    await expect.poll(() => mwTime(r)).toBeCloseTo(last.start, 2);
    // A scene only seeks: the range stays the person's.
    expect(await mwRange(r)).toEqual([0]);
    await shot(r, "media-window-scenes");
    await dlg.locator('[data-act="close"]').click();
    await expect.poll(() => page.locator("dialog.mw-dlg").count()).toBe(0);
  });

  it("Settings shows the model with the other local models, and a switch for the automatic index", async () => {
    const { page } = r;
    await page.click("#settings");
    const card = page.locator("dialog.settings .rfm-panel");
    const line = card.locator(".ftm-row");
    await line.waitFor();
    // Under the auto reframe and face models, in the same card (the meaning and screen text models' rows follow).
    expect(await card.locator(".set-label").textContent()).toBe(t("reframe.localModels"));
    expect(await card.locator(".set-row").count()).toBe(6);
    expect((await line.locator("span").first().textContent())?.trim()).toBe(t("footage.title"));
    const status = await call<FootageModelStatus>(r, "GET", "/api/settings/footage-model");
    expect(status.state).toBe("ready");
    await expect.poll(() => line.locator(".ftm-state").getAttribute("data-state")).toBe("ready");
    expect(await line.locator(".ftm-state .state-badge").getAttribute("data-state")).toBe("ready");
    expect(await line.locator(".info").getAttribute("data-tip")).toContain("SigLIP 2");
    // The explanation is in the tooltip, not on the page.
    expect(await line.textContent()).not.toContain("computer");
    expect(await line.locator('[data-act="footage-model-download"]').isVisible()).toBe(false);

    const auto = card.locator("input.set-footage-auto");
    const row = card.locator(".ftm-auto");
    expect((await row.locator("span").first().textContent())?.trim()).toBe(t("footageUi.auto"));
    expect(await row.locator(".info").getAttribute("data-tip")).toBe(t("footageUi.autoTip"));
    expect(await row.textContent()).not.toContain(t("footageUi.autoTip").split("\n")[0]);
    expect(await auto.isChecked()).toBe(true);
    await auto.uncheck();
    await expect.poll(async () => (await call<SettingsView>(r, "GET", "/api/settings")).footageIndexAuto).toBe(false);
    await auto.check();
    await expect.poll(async () => (await call<SettingsView>(r, "GET", "/api/settings")).footageIndexAuto).toBe(true);
    await card.scrollIntoViewIfNeeded();
    await shot(r, "settings-local-models");
    await page.keyboard.press("Escape");
    await expect.poll(() => page.locator("dialog.settings").count()).toBe(0);
  });
});

// ---------------------------------------------------------------------------

describe("without the model", () => {
  let r: Running;
  const model = () => call<FootageModelStatus>(r, "GET", "/api/settings/footage-model");
  const offer = () => r.page.locator('.fq-drop .fq-offer[data-offer="footage-offer"]');
  const size = () => `${Math.round(TOTAL / 1e6)} MB`;

  beforeAll(async () => {
    r = await start("offer", "download");
    await openPage(r);
  }, 240_000);
  afterAll(async () => {
    await r?.page?.close();
    await r?.srv.close();
  });

  it("what is said is still found, the line says only that was searched, and a discreet row offers the model", async () => {
    const { page } = r;
    expect((await model()).state).toBe("missing");
    // Nothing runs in the background: no mark.
    expect(await page.locator('.bar [data-act="background"]').isVisible()).toBe(false);
    const drop = await ask(r, "purple elephant");
    const res = await search(r, { q: "purple elephant", scope: "timeline" });
    expect(res.model).toBe("missing");
    expect(res.hits).toHaveLength(1);
    const rows = drop.locator(".fq-hit");
    expect(await rows.count()).toBe(1);
    expect(await rows.first().getAttribute("data-source")).toBe("speech");
    expect(await rows.first().locator(".fq-time").textContent()).toBe("0:33");
    expect(await rows.first().locator(".fq-text").textContent()).toContain("purple elephant");
    expect(await drop.locator(".fq-foot").textContent()).toBe(t("footageUi.lookedText"));

    await offer().waitFor({ state: "visible" });
    expect(await offer().getAttribute("data-state")).toBe("missing");
    expect(await offer().locator(".fq-offer-text").textContent()).toBe(t("footageUi.offer", { size: size() }));
    expect(await offer().locator('[data-act="footage-offer-download"]').getAttribute("data-tip")).toBe(t("reframe.modelDownload", { size: size() }));
    expect(await offer().locator('[data-act="footage-offer-pause"]').isVisible()).toBe(false);
    expect(await offer().locator(".fq-offer-ico").getAttribute("data-tip")).toBe(t("footageUi.offerTip"));
    await shot(r, "search-no-model-offer");

    // Nothing matches: one line says so (and the offer stays).
    const none = await ask(r, "zebra crossing");
    expect(await none.locator(".fq-hit").count()).toBe(0);
    expect(await none.locator(".fq-empty").textContent()).toBe(t("footageUi.none"));
    await offer().waitFor({ state: "visible" });
  });

  it("the offer can be dismissed, and is not shown again", async () => {
    const { page } = r;
    await offer().locator('[data-act="footage-offer-dismiss"]').click();
    await offer().waitFor({ state: "hidden" });
    expect(await page.evaluate(() => localStorage.getItem("chrisCut.footageOfferDismissed"))).toBe("1");
    const drop = await ask(r, "elephant");
    expect(await drop.locator(".fq-hit").count()).toBe(1);
    expect(await offer().isVisible()).toBe(false);
    // (Forgotten again, for the rest of this file.)
    await page.evaluate(() => localStorage.removeItem("chrisCut.footageOfferDismissed"));
    await ask(r, "purple");
    await offer().waitFor({ state: "visible" });
  });

  it("the download runs from the offer with its progress, pauses, and resumes; then the pictures are searched", async () => {
    const { page } = r;
    await offer().locator('[data-act="footage-offer-download"]').click();
    // The fake server holds the last file at half: the download is on its way until it is paused.
    await expect.poll(() => offer().getAttribute("data-state")).toBe("downloading");
    await expect.poll(async () => (await model()).downloading?.received ?? 0).toBeGreaterThan(FILES["/tokenizer.model"].length + FILES["/onnx/vision_model_fp16.onnx"].length + 20_000);
    await expect.poll(() => offer().locator(".fq-offer-text").textContent()).toMatch(new RegExp(`^${t("footageUi.offerProgress", { pct: "(\\d+)" })}$`));
    await expect.poll(async () => Number(/(\d+)%/.exec((await offer().locator(".fq-offer-text").textContent()) ?? "")?.[1] ?? 0)).toBeGreaterThan(35);
    expect(await offer().locator(".fq-offer-bar").isVisible()).toBe(true);
    expect(await offer().locator('[data-act="footage-offer-download"]').isVisible()).toBe(false);
    expect(await offer().locator('[data-act="footage-offer-dismiss"]').isVisible()).toBe(false);
    await shot(r, "search-no-model-downloading");

    await offer().locator('[data-act="footage-offer-pause"]').click();
    await expect.poll(() => offer().getAttribute("data-state")).toBe("paused");
    const paused = await model();
    expect(paused.state).toBe("paused");
    const pct = Math.floor(((paused.partial ?? 0) / paused.size) * 100);
    expect(pct).toBeGreaterThan(35);
    expect(await offer().locator(".fq-offer-text").textContent()).toBe(t("footageUi.offerPaused", { pct }));
    expect(await offer().locator('[data-act="footage-offer-download"]').getAttribute("data-tip")).toBe(t("reframe.modelResume", { pct }));
    // What is said is still found meanwhile.
    expect(await page.locator(".fq-drop .fq-hit").count()).toBe(1);

    // Settings says the same, in the model's line.
    await page.click("#settings");
    const line = page.locator("dialog.settings .rfm-panel .ftm-row");
    await expect.poll(() => line.locator(".ftm-state").getAttribute("data-state")).toBe("paused");
    expect(await line.locator(".ftm-state").textContent()).toBe(t("reframe.statePartial", { pct }));
    expect(await line.locator('[data-act="footage-model-download"]').getAttribute("data-tip")).toBe(t("reframe.modelResume", { pct }));
    await page.keyboard.press("Escape");
    await expect.poll(() => page.locator("dialog.settings").count()).toBe(0);

    // Resumed from the offer, it ends: the row goes away and the search looks at the pictures too.
    await ask(r, "purple");
    await offer().waitFor({ state: "visible" });
    await offer().locator('[data-act="footage-offer-download"]').click();
    await expect.poll(async () => (await model()).state, { timeout: 60_000 }).toBe("ready");
    await offer().waitFor({ state: "hidden" });
    await expect.poll(async () => Object.values((await call<FootageState>(r, "GET", "/api/footage")).files).filter((f) => f.state === "ready").length, { timeout: 90_000 }).toBe(3);
    const drop = await ask(r, "yellow");
    const res = await search(r, { q: "yellow", scope: "timeline" });
    expect(res.model).toBe("ready");
    expect(res.hits[0]).toMatchObject({ asset: "long", source: "visual" });
    expect(await drop.locator(".fq-hit").first().getAttribute("data-source")).toBe("visual");
    await expect.poll(() => drop.locator(".fq-foot").textContent()).toBe(tn("footageUi.looked", 2, { indexed: 2 }));
    expect(await offer().isVisible()).toBe(false);
    await closeSearch(r);
  });

  it("Settings downloads, pauses and removes the model, like the other local models", async () => {
    const { page } = r;
    await page.click("#settings");
    const line = page.locator("dialog.settings .rfm-panel .ftm-row");
    await expect.poll(() => line.locator(".ftm-state").getAttribute("data-state")).toBe("ready");
    expect(await line.locator(".ftm-state .state-badge").getAttribute("data-tip")).toBe(t("reframe.stateInstalled", { size: size() }));
    expect(await line.locator('[data-act="footage-model-download"]').isVisible()).toBe(false);

    // Removed (after a question): not downloaded, with the download button.
    page.once("dialog", (d) => {
      expect(d.message()).toBe(t("footageUi.modelRemoveConfirm"));
      void d.accept();
    });
    await line.locator('[data-act="footage-model-remove"]').click();
    await expect.poll(() => line.locator(".ftm-state").getAttribute("data-state")).toBe("missing");
    expect(await line.locator(".ftm-state").textContent()).toBe(t("reframe.stateNone"));
    expect((await model()).state).toBe("missing");
    expect(await line.locator('[data-act="footage-model-download"]').getAttribute("data-tip")).toBe(t("reframe.modelDownload", { size: size() }));

    // Downloading shows its progress and can be paused; what came stays.
    await line.locator('[data-act="footage-model-download"]').click();
    await expect.poll(() => line.locator(".ftm-state").getAttribute("data-state")).toBe("downloading");
    await expect.poll(async () => (await model()).downloading?.received ?? 0).toBeGreaterThan(FILES["/tokenizer.model"].length + FILES["/onnx/vision_model_fp16.onnx"].length + 20_000);
    expect(await page.locator("dialog.settings .rfm-panel .ftm-bar").isVisible()).toBe(true);
    await line.locator('[data-act="footage-model-cancel"]').click();
    await expect.poll(() => line.locator(".ftm-state").getAttribute("data-state")).toBe("paused");
    expect((await model()).partial ?? 0).toBeGreaterThan(0);
    // Resumed, it ends.
    await line.locator('[data-act="footage-model-download"]').click();
    await expect.poll(() => line.locator(".ftm-state").getAttribute("data-state"), { timeout: 60_000 }).toBe("ready");
    // The button that was pressed went away: Esc still closes Settings.
    await page.keyboard.press("Escape");
    await expect.poll(() => page.locator("dialog.settings").count()).toBe(0);
  });
});

describe("the page", () => {
  it("had no script error", () => {
    expect(errors).toEqual([]);
  });
});
