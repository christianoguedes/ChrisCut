/**
 * The search by meaning in the editor, driven in headless Chrome: a hit found
 * by meaning (its icon and tooltip, Enter goes to it), the background mark
 * while a transcript is read, the offer to download the model under the
 * results (only one offer row at a time, the pictures' first; only when a file
 * in scope has a transcript; dismissed for good), its download with progress,
 * pause and resume from a fake model server that holds at half, and the
 * model's row in Settings.
 *
 * A FAKE embedder (test/helpers.ts) stands in for gte-multilingual-base: never
 * the real model.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHash, randomBytes } from "node:crypto";
import { copyFile, mkdir, writeFile } from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { chromium, type Browser, type Locator, type Page } from "playwright";
import { runFfmpeg } from "../src/core/ffmpeg.js";
import { folderName } from "../src/core/folder-names.js";
import { CACHE_DIR } from "../src/core/proxy.js";
import { t } from "../src/i18n/index.js";
import type { MeaningModelSpec } from "../src/server/meaning-model.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import { UserSettings } from "../src/server/settings.js";
import type { MeaningModelStatus, ProjectSnapshot } from "../src/server/types.js";
import { fakeMeaningEmbedder, fakeMeaningModel, freshDir, type MeaningEmbedderLog } from "./helpers.js";

// ---------------------------------------------------------------------------
// A fake model server: under /slow the model file stops halfway on its first request and waits to be
// paused; the resume (a Range request) goes to the end.

const TOK = "/tok/sentencepiece.bpe.model";
const MODEL = "/onnx/model_quantized.onnx";
const FILES: Record<string, Buffer> = { [TOK]: randomBytes(8 * 1024), [MODEL]: randomBytes(192 * 1024) };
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
    const hold = name === MODEL;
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
const slowSpec = (): MeaningModelSpec => ({
  name: "gte_test",
  files: [
    { part: "tokenizer", name: "sentencepiece.bpe.model", url: `${modelUrl}/slow${TOK}`, size: FILES[TOK].length, sha256: sha(FILES[TOK]) },
    { part: "model", name: "model_quantized.onnx", url: `${modelUrl}/slow${MODEL}`, size: FILES[MODEL].length, sha256: sha(FILES[MODEL]) },
  ],
});

// ---------------------------------------------------------------------------
// The project

const FILLER = ["então", "gente", "vai", "falar", "sobre", "isso", "aqui", "com", "calma", "hoje"];
const sentence = (phrase: string) => {
  const words = phrase.split(" ");
  for (let i = 0; words.length < 35; i++) words.push(FILLER[i % FILLER.length]);
  words[words.length - 1] += ".";
  return words;
};
/** Three passages: price (0–10.5 s), light (10.5–21 s), deadline (21–31.5 s). */
const TALK = [...sentence("o pacote sai por quatrocentos reais"), ...sentence("eu uso uma softbox grande como luz principal"), ...sentence("as matrículas vão até domingo")];

let dir: string;
let sources: string;
let browser: Browser;
const errors: string[] = [];

/**
 * talk.mp4 (32 s) with TALK as its transcript and silent.mp4 (8 s) without one.
 * "ready": talk on the timeline at 5 s (c1, the whole file). "offer": only silent on the timeline (c1); talk is in the library.
 */
async function makeProject(name: string, kind: "ready" | "offer"): Promise<string> {
  const root = path.join(dir, name);
  await mkdir(path.join(root, "media"), { recursive: true });
  for (const f of ["talk.mp4", "silent.mp4"]) await copyFile(path.join(sources, f), path.join(root, "media", f));
  const cache = path.join(root, CACHE_DIR, folderName("transcripts"));
  await mkdir(cache, { recursive: true });
  const words = TALK.map((text, i) => ({ id: i, text, start: i * 0.3, end: i * 0.3 + 0.25, type: "word" }));
  await writeFile(path.join(cache, "talk.json"), JSON.stringify({ transcript: { assetId: "talk", language: "pt", duration: 32, model: "test", createdAt: "2026-01-01T00:00:00Z", words }, analysis: null }));
  const file = path.join(root, `${name}.chris`);
  await writeFile(
    file,
    JSON.stringify({
      format: { aspect: "16:9", width: 320, height: 180, fps: 30 },
      assets: [
        { id: "talk", type: "video", path: "media/talk.mp4", name: "talk.mp4" },
        { id: "silent", type: "video", path: "media/silent.mp4", name: "silent.mp4" },
      ],
      tracks: [{ id: "v1" }],
      clips: kind === "ready" ? [{ id: "c1", asset: "talk", track: "v1", start: 5, in: 0, out: 32 }] : [{ id: "c1", asset: "silent", track: "v1", start: 0, in: 0, out: 8 }],
    }),
  );
  return file;
}

interface Running {
  srv: RunningServer;
  log: MeaningEmbedderLog;
}

async function start(name: string, kind: "ready" | "offer", log: MeaningEmbedderLog): Promise<Running> {
  const file = await makeProject(name, kind);
  const settings = await new UserSettings(path.join(dir, name, "user", "settings.json")).load();
  await settings.update({ visualLogAuto: false });
  const fake = await fakeMeaningModel(path.join(dir, name, "model"));
  const srv = await startServer({
    projectFile: file,
    port: 0,
    log: false,
    settings,
    renderHyperframes: false,
    encoderProbe: async () => false,
    agentAuthStatus: async () => ({ loggedIn: true, authMethod: "claude.ai" }),
    agents: { dir: path.join(dir, name, "agentes"), searchSystem: false, env: {}, home: path.join(dir, name, "home") },
    footageModel: { override: () => null, fetch: async () => new Response("no", { status: 503 }) },
    meaningModel: kind === "ready" ? fake.options : { spec: slowSpec(), fetch: (url, init) => fetch(url, init), override: () => null },
    meaningEmbedder: fakeMeaningEmbedder(log),
    meaningTuning: { saveEvery: 1 },
  });
  return { srv, log };
}

/** A page of its own (a fresh browser context: nothing dismissed), the pictures' offer dismissed unless asked. */
async function openPage(r: Running, o: { pictureOffer?: boolean; clips: number }): Promise<Page> {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on("pageerror", (e) => errors.push(e.message));
  const pictureOffer = !!o.pictureOffer;
  await page.addInitScript((show) => {
    localStorage.setItem("chrisCut.chatOpen", "0");
    // The screen text model's offer has its own test (screen-text-ui.test.ts).
    localStorage.setItem("chrisCut.screenTextOfferDismissed", "1");
    if (!show) localStorage.setItem("chrisCut.footageOfferDismissed", "1");
  }, pictureOffer);
  await page.goto(r.srv.url);
  await page.waitForFunction((n) => window.chrisCut?.state().clips === n, o.clips, { timeout: 90_000 });
  await page.waitForFunction(() => document.querySelectorAll("#library .lib-item:not(.missing)").length === 2, null, { timeout: 90_000 });
  return page;
}

async function ask(page: Page, q: string): Promise<Locator> {
  await page.locator(".tl-toolbar .fq-input").fill(q);
  const drop = page.locator(`.fq-drop[data-q="${q}"]`);
  await drop.waitFor({ state: "visible" });
  return drop;
}
const scopeOf = (page: Page) => page.locator('[data-act="footage-scope"]').getAttribute("data-scope");
async function setScope(page: Page, scope: "timeline" | "library"): Promise<void> {
  if ((await scopeOf(page)) !== scope) await page.click('[data-act="footage-scope"]');
  expect(await scopeOf(page)).toBe(scope);
}
const snap = async (r: Running) => (await (await fetch(r.srv.url + "/api/project")).json()) as ProjectSnapshot;
const status = async (r: Running) => (await (await fetch(r.srv.url + "/api/settings/meaning-model")).json()) as MeaningModelStatus;

beforeAll(async () => {
  dir = await freshDir("meaning-ui");
  sources = path.join(dir, "sources");
  await mkdir(sources, { recursive: true });
  await runFfmpeg([
    "-f", "lavfi", "-i", "color=c=0x336699:s=320x180:r=30:d=32",
    "-f", "lavfi", "-i", "sine=f=330:d=32:sample_rate=48000",
    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", path.join(sources, "talk.mp4"),
  ]);
  await runFfmpeg(["-f", "lavfi", "-i", "color=c=0x993366:s=320x180:r=30:d=8", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", path.join(sources, "silent.mp4")]);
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
  let page: Page;
  let release!: () => void;
  const log: MeaningEmbedderLog = { texts: [], made: 0, released: 0, hold: new Promise<void>((res) => (release = res)) };

  beforeAll(async () => {
    r = await start("ready", "ready", log);
    page = await openPage(r, { clips: 1 });
  }, 240_000);
  afterAll(async () => {
    release?.();
    await page?.close();
    await r?.srv.close();
  });

  it("the background mark says a transcript is being read", async () => {
    const mark = page.locator('.bar [data-act="background"]');
    await expect.poll(async () => (await mark.getAttribute("data-tip")) ?? "", { timeout: 90_000 }).toContain(t("meaning.bg", { label: "talk.mp4", pct: 0 }));
    release();
    log.hold = undefined;
    await expect.poll(async () => (await snap(r)).meaning?.talk?.state, { timeout: 30_000 }).toBe("ready");
  });

  it("a hit found by meaning has the speech icon with its own tooltip; Enter goes to it on the timeline", async () => {
    const drop = await ask(page, "quanto custa");
    const row = drop.locator(".fq-hit").first();
    await row.waitFor();
    const how = row.locator(".fq-how");
    expect(await how.getAttribute("data-how")).toBe("meaning");
    expect(await how.getAttribute("data-tip")).toBe(t("meaning.byMeaning"));
    expect(await row.locator(".fq-text").textContent()).toMatch(/^o pacote sai por quatrocentos reais/);
    // No offer: the model is there (and the pictures' one was dismissed).
    expect(await drop.locator(".fq-offer:visible").count()).toBe(0);
    await page.locator(".tl-toolbar .fq-input").press("Enter");
    await expect.poll(() => page.evaluate(() => window.chrisCut.state().time)).toBeCloseTo(5, 2);
    // A hit by its words keeps the speech tooltip.
    const words = await ask(page, "softbox grande");
    expect(await words.locator(".fq-hit .fq-how").first().getAttribute("data-how")).toBe("speech");
  });
});

describe("without the model", () => {
  let r: Running;
  const log: MeaningEmbedderLog = { texts: [], made: 0, released: 0 };
  const offerOf = (page: Page) => page.locator('.fq-drop .fq-offer[data-offer="meaning-offer"]');
  const pictures = (page: Page) => page.locator('.fq-drop .fq-offer[data-offer="footage-offer"]');
  const size = () => `${Math.round(TOTAL / 1e6)} MB`;

  beforeAll(async () => {
    r = await start("offer", "offer", log);
  }, 240_000);
  afterAll(async () => {
    await r?.srv.close();
  });

  it("one offer at a time: the pictures' first; the meaning one only with a transcript in scope; dismissed, never again", async () => {
    const page = await openPage(r, { pictureOffer: true, clips: 1 });
    try {
      await setScope(page, "library");
      await ask(page, "quanto custa");
      await pictures(page).waitFor({ state: "visible" });
      expect(await offerOf(page).isVisible()).toBe(false);
      // The pictures' offer dismissed: the meaning one shows.
      await pictures(page).locator('[data-act="footage-offer-dismiss"]').click();
      await ask(page, "quanto custa já");
      await offerOf(page).waitFor({ state: "visible" });
      expect(await offerOf(page).locator(".fq-offer-text").textContent()).toBe(t("meaning.offer", { size: size() }));
      expect(await offerOf(page).locator(".fq-offer-ico").getAttribute("data-tip")).toBe(t("meaning.onboardingTip"));
      // Only the silent file on the timeline: nothing said there, nothing offered.
      await setScope(page, "timeline");
      await page.locator('.fq-drop[data-q="quanto custa já"][data-scope="timeline"]').waitFor({ state: "visible" });
      await expect.poll(() => offerOf(page).isVisible()).toBe(false);
      await setScope(page, "library");
      await offerOf(page).waitFor({ state: "visible" });
      // Dismissed: not again, not after a reload.
      await offerOf(page).locator('[data-act="meaning-offer-dismiss"]').click();
      await offerOf(page).waitFor({ state: "hidden" });
      expect(await page.evaluate(() => localStorage.getItem("chrisCut.meaningOfferDismissed"))).toBe("1");
      await ask(page, "quanto custa hoje");
      await page.waitForTimeout(300);
      expect(await offerOf(page).isVisible()).toBe(false);
      await page.reload();
      await page.waitForFunction(() => window.chrisCut?.state().clips === 1, null, { timeout: 90_000 });
      await ask(page, "quanto custa");
      await page.waitForTimeout(300);
      expect(await offerOf(page).isVisible()).toBe(false);
    } finally {
      await page.close();
    }
  });

  it("the download runs from the offer with its progress, pauses and resumes; then the passage is found by meaning", async () => {
    const page = await openPage(r, { clips: 1 });
    try {
      await setScope(page, "library");
      await ask(page, "quanto custa");
      const offer = offerOf(page);
      await offer.waitFor({ state: "visible" });
      await offer.locator('[data-act="meaning-offer-download"]').click();
      await expect.poll(() => offer.getAttribute("data-state")).toBe("downloading");
      await expect.poll(async () => Number(/(\d+)%/.exec((await offer.locator(".fq-offer-text").textContent()) ?? "")?.[1] ?? 0)).toBeGreaterThan(35);
      expect(await offer.locator(".fq-offer-text").textContent()).toMatch(new RegExp(`^${t("meaning.offerProgress", { pct: "\\d+" })}$`));
      expect(await offer.locator('[data-act="meaning-offer-dismiss"]').isVisible()).toBe(false);
      await offer.locator('[data-act="meaning-offer-pause"]').click();
      await expect.poll(() => offer.getAttribute("data-state")).toBe("paused");
      const pct = Math.floor(((await status(r)).partial! / TOTAL) * 100);
      expect(await offer.locator(".fq-offer-text").textContent()).toBe(t("meaning.offerPaused", { pct }));
      // Resumed, it ends: the row goes away, and the list is asked again until the transcript is read.
      await offer.locator('[data-act="meaning-offer-download"]').click();
      await offer.waitFor({ state: "hidden", timeout: 60_000 });
      expect((await status(r)).state).toBe("ready");
      await expect.poll(() => page.locator('.fq-drop .fq-hit .fq-how[data-how="meaning"]').count(), { timeout: 30_000 }).toBe(1);
    } finally {
      await page.close();
    }
  });

  it("Settings shows the model's row with the local models: downloaded, then removed", async () => {
    const page = await openPage(r, { clips: 1 });
    try {
      await page.click("#settings");
      const line = page.locator("dialog.settings .rfm-panel .mnm-row");
      await line.waitFor();
      expect((await line.locator("span").first().textContent())?.trim()).toBe(t("meaning.title"));
      expect(await line.locator(".info").getAttribute("data-tip")).toBe(t("meaning.onboardingTip"));
      await expect.poll(() => line.locator(".mnm-state").getAttribute("data-state")).toBe("ready");
      expect(await line.locator('[data-act="meaning-model-download"]').isVisible()).toBe(false);
      page.once("dialog", (d) => {
        expect(d.message()).toBe(t("meaning.modelRemoveConfirm"));
        void d.accept();
      });
      await line.locator('[data-act="meaning-model-remove"]').click();
      await expect.poll(() => line.locator(".mnm-state").getAttribute("data-state")).toBe("missing");
      expect(await line.locator('[data-act="meaning-model-download"]').getAttribute("data-tip")).toBe(t("reframe.modelDownload", { size: size() }));
      await page.keyboard.press("Escape");
    } finally {
      await page.close();
    }
  });
});

describe("the pages", () => {
  it("had no script error", () => {
    expect(errors).toEqual([]);
  });
});
