/**
 * Auto reframe outside the dialog, driven in headless Chrome:
 *  - Settings › Performance › Local models: the detector model's row (a FAKE
 *    download: progress, pause, resume, downloaded);
 *  - the inspector's "Auto reframe" section (web/src/ui/inspector.ts): the
 *    analysis running (spinner with %, stop), done (check with the number of
 *    keyframes, the chosen person, smoothness and framing), framing and
 *    smoothness recomputed in the browser from the cached analysis (no new
 *    detection, one undo step each, live while the slider is dragged), a
 *    clip that changed (analysed again), a failed analysis (retry) and
 *    removing it;
 *  - the first-run setup's step 3: "Local models" checked by default, the
 *    choice saved, and finishing the setup starts the download.
 * A FAKE detector and a FAKE model server: never YOLOX.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { mkdir, readdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { runFfmpeg } from "../src/core/ffmpeg.js";
import { reframeFolder, type ReframeDetector } from "../src/core/reframe-analyze.js";
import { t, tn } from "../src/i18n/index.js";
import type { ModelSpec } from "../src/server/model-download.js";
import type { FaceModelSpec } from "../src/server/face-model.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import { UserSettings } from "../src/server/settings.js";
import { startSetupServer } from "../src/server/setup-server.js";
import type { ReframeModelStatus } from "../src/server/types.js";
import { freshDir } from "./helpers.js";

let srv: RunningServer;
let browser: Browser;
let page: Page;
let dir: string;
const errors: string[] = [];

/** Person A walks to the right over the 4 s clip; person B stands at the right. */
const personA = (time: number) => {
  const cx = 0.25 + 0.1 * time;
  return [cx - 0.06, 0.25, cx + 0.06, 0.95, 0.9];
};
const PERSON_B = [0.8, 0.4, 0.9, 0.8, 0.6];
const detectedAt: number[] = [];
let slow = false;
let fail = false;
const fakeDetector: ReframeDetector = async (_rgb, _w, _h, time) => {
  if (fail) throw new Error("detector broke");
  detectedAt.push(time);
  if (slow) await new Promise((r) => setTimeout(r, 60));
  return [personA(time), PERSON_B];
};

// The fake model: 1.5 MB served in small pieces, so the progress shows; a Range request resumes.
const MODEL = Buffer.alloc(1_500_000, 3);
const spec: ModelSpec = { name: "yolox_test", file: "yolox_test.onnx", url: "http://fake.invalid/yolox.onnx", sha256: createHash("sha256").update(MODEL).digest("hex"), size: MODEL.length };
function modelFetch(calls: (string | undefined)[]) {
  return async (_url: string, init?: { headers?: Record<string, string>; signal?: AbortSignal }) => {
    const range = init?.headers?.range ?? init?.headers?.Range;
    calls.push(range);
    const from = Number(/^bytes=(\d+)-$/.exec(range ?? "")?.[1] ?? 0);
    let at = from;
    const body = new ReadableStream<Uint8Array>({
      async pull(c) {
        await new Promise((r) => setTimeout(r, 40));
        if (init?.signal?.aborted) return c.error(new Error("aborted"));
        if (at >= MODEL.length) return c.close();
        const n = Math.min(50_000, MODEL.length - at);
        c.enqueue(new Uint8Array(MODEL.subarray(at, at + n)));
        at += n;
      },
    });
    return new Response(body, {
      status: from ? 206 : 200,
      headers: { "content-length": String(MODEL.length - from), ...(from ? { "content-range": `bytes ${from}-${MODEL.length - 1}/${MODEL.length}` } : {}) },
    });
  };
}
const ranges: (string | undefined)[] = [];
// The face model: two files, both the same fake bytes.
const sha = createHash("sha256").update(MODEL).digest("hex");
const faceSpec: FaceModelSpec = {
  name: "face_test",
  base: "http://fake.invalid/",
  files: [
    { part: "detector", path: "face_detector.onnx", size: MODEL.length, sha256: sha },
    { part: "landmarks", path: "face_landmarks_detector.onnx", size: MODEL.length, sha256: sha },
  ],
};
const faceCalls: (string | undefined)[] = [];

const TARGET = { t: 1, box: personA(1).slice(0, 4) };

beforeAll(async () => {
  dir = await freshDir("reframe-inspector");
  const media = path.join(dir, "proj", "media");
  await mkdir(media, { recursive: true });
  await runFfmpeg(["-f", "lavfi", "-i", "testsrc2=s=320x180:r=30:d=4", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", path.join(media, "walk.mp4")]);
  const file = path.join(dir, "proj", "seguir.chris");
  await writeFile(
    file,
    JSON.stringify({
      format: { aspect: "9:16", width: 180, height: 320, fps: 30 },
      assets: [{ id: "v", type: "video", path: "media/walk.mp4" }],
      tracks: [{ id: "v1" }],
      clips: [{ id: "c", asset: "v", track: "v1", start: 0, in: 0, out: 3, keyframes: { opacity: [{ t: 0, v: 1 }, { t: 2, v: 0.5 }] } }],
      editor: { playhead: 1, selection: { kind: "clip", id: "c" } },
    }),
  );
  srv = await startServer({
    projectFile: file,
    port: 0,
    log: false,
    renderHyperframes: false,
    encoderProbe: async () => false,
    reframeModel: { dir: path.join(dir, "model"), spec, fetch: modelFetch(ranges), override: () => null },
    faceModel: { dir: path.join(dir, "face"), spec: faceSpec, fetch: modelFetch(faceCalls), override: () => null },
    reframeDetector: () => fakeDetector,
  });
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(() => localStorage.setItem("chrisCut.chatOpen", "0"));
  await page.goto(srv.url);
  await page.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 90_000 });
});

afterAll(async () => {
  await browser?.close();
  await srv?.close();
});

/**
 * The analyses are cached per file (every person in them): a test that needs a
 * new analysis puts them aside first; the returned function brings them back.
 */
async function stashTracks(): Promise<() => Promise<void>> {
  const folder = reframeFolder(path.join(dir, "proj"));
  const aside = path.join(dir, `tracks-aside-${Date.now()}`);
  await mkdir(aside, { recursive: true });
  const names = await readdir(folder).catch(() => [] as string[]);
  for (const n of names) await rename(path.join(folder, n), path.join(aside, n));
  return async () => {
    for (const n of names) await rename(path.join(aside, n), path.join(folder, n)).catch(() => undefined);
    await rm(aside, { recursive: true, force: true });
  };
}

const sec = () => page.locator(".insp .rf-sec");
const clipC = () => page.evaluate(() => window.chrisCut.store.project.clips.find((c) => c.id === "c")!);
const keyX = async () => JSON.stringify((await clipC()).keyframes?.x);
const post = (body: unknown) =>
  page.evaluate(async (b) => (await fetch("/api/reframe/c", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) })).status, body);
const undo = async () => {
  const before = await page.evaluate(() => JSON.stringify(window.chrisCut.store.project));
  await page.evaluate(() => window.chrisCut.store.undo());
  await page.waitForFunction((b) => JSON.stringify(window.chrisCut.store.project) !== b, before);
};

describe("Settings › Local models", () => {
  it("downloads the auto reframe model: progress, pause, resume, downloaded", async () => {
    await page.locator("#settings").click();
    const card = page.locator("dialog.settings .rfm-panel");
    const panel = card.locator('[data-model="reframe-model"]');
    await panel.locator(".wh-state[data-state=none]").waitFor();
    expect(await card.locator(".set-label").textContent()).toBe(t("reframe.localModels"));
    expect(await panel.locator(".wh-none").textContent()).toBe(t("reframe.stateNone"));
    // In the Performance section.
    expect(await page.locator('dialog.settings .set-sec[data-sec="desempenho"] .rfm-panel').count()).toBe(1);
    const get = panel.locator('[data-act="reframe-model-download"]');
    expect(await get.getAttribute("data-tip")).toBe(t("reframe.modelDownload", { size: "2 MB" }));
    await get.click();
    await panel.locator(".wh-state[data-state=downloading]").waitFor();
    await expect.poll(() => panel.locator(".wh-bar > i").evaluate((e) => parseFloat((e as HTMLElement).style.width) || 0)).toBeGreaterThan(0);
    await panel.locator('[data-act="reframe-model-cancel"]').click();
    await panel.locator(".wh-state[data-state=partial]").waitFor();
    expect(await get.getAttribute("data-tip")).toMatch(/\d+%/);
    expect(await panel.locator('[data-act="reframe-model-remove"]').isVisible()).toBe(true);
    await get.click();
    await panel.locator(".wh-state[data-state=installed]").waitFor({ timeout: 20_000 });
    expect(ranges[0]).toBeUndefined();
    expect(ranges.at(-1)).toMatch(/^bytes=\d+-$/);
    expect(await panel.locator(".state-badge.ready").getAttribute("data-tip")).toBe(t("reframe.stateInstalled", { size: "2 MB" }));
    expect(await get.isHidden()).toBe(true);

    // The face model "Who speaks" reads the mouths with: its own line, the same buttons.
    const face = card.locator('[data-model="face-model"]');
    expect(await face.locator(".set-row > span").first().textContent()).toBe(t("reframe.faceModelName") + " ");
    await face.locator(".wh-state[data-state=none]").waitFor();
    await face.locator('[data-act="face-model-download"]').click();
    await face.locator(".wh-state[data-state=installed]").waitFor({ timeout: 30_000 });
    expect(faceCalls.length).toBeGreaterThanOrEqual(2);
    page.once("dialog", (d) => void d.accept());
    await face.locator('[data-act="face-model-remove"]').click();
    await face.locator(".wh-state[data-state=none]").waitFor();
    await page.locator("dialog.settings header .ib").click();
    await page.locator("dialog.settings").waitFor({ state: "detached" });
  });
});

describe("the inspector's auto reframe section", () => {
  it("is not there before a reframe", async () => {
    await page.locator(".insp .insp-name").waitFor();
    expect(await sec().count()).toBe(0);
  });

  it("while analysing: spinner with %, the chosen person, stop; then done: check, smoothness, framing", async () => {
    slow = true;
    expect(await post({ target: TARGET, smoothness: 0.5, framing: "medium" })).toBe(202);
    await page.locator('.insp .rf-sec[data-reframe="working"]').waitFor({ timeout: 10_000 });
    // Above "Motion".
    const titles = await page.locator(".insp section h3").evaluateAll((hs) => hs.map((h) => h.firstChild?.textContent));
    expect(titles.indexOf(t("reframe.title"))).toBe(titles.indexOf(t("inspector.motion")) - 1);
    await expect.poll(async () => (await sec().locator(".rf-state small").textContent()) ?? "", { timeout: 10_000 }).toMatch(/^[1-9]\d*%$/);
    expect(await sec().locator(".rf-state").getAttribute("data-tip")).toMatch(new RegExp(t("reframe.working", { pct: 999 }).replace("999", "\\d+")));
    expect(await sec().locator('[data-act="reframe-cancel"]').getAttribute("data-tip")).toBe(t("reframe.cancel"));
    expect(await sec().locator(".rf-chip").textContent()).toBe(t("reframe.chosen"));
    expect(await sec().locator('[data-act="reframe-smooth"]').count()).toBe(0);
    slow = false;
    await page.locator('.insp .rf-sec[data-reframe="ready"]').waitFor({ timeout: 30_000 });
    const c = await clipC();
    expect(c.reframe).toMatchObject({ smoothness: 0.5, framing: "medium" });
    const times = new Set([...(c.keyframes?.x ?? []), ...(c.keyframes?.y ?? [])].map((k) => k.t));
    expect(times.size).toBeGreaterThan(1);
    expect(await sec().locator(".rf-state.ready small").textContent()).toBe(String(times.size));
    expect(await sec().locator(".rf-state").getAttribute("data-tip")).toBe(tn("reframe.ready", times.size));
    // The chosen person's head, cut from the frame they were picked on.
    expect(await sec().locator(".rf-face").evaluate((e) => (e as HTMLElement).style.backgroundImage)).toContain("/api/reframe/c/frame?t=1");
    expect(await sec().locator('[data-act="reframe-smooth"]').inputValue()).toBe("50");
    expect(await sec().locator(".rf-val").textContent()).toBe("50%");
    expect(await sec().locator(".rf-framing button.on").getAttribute("data-framing")).toBe("medium");
    expect(await sec().locator(".rf-framing button").allTextContents()).toEqual([t("reframe.tight"), t("reframe.medium"), t("reframe.wide")]);
    expect(await sec().locator('[data-act="reframe-change"]').getAttribute("data-tip")).toBe(t("reframe.change"));
    expect(await sec().locator('[data-act="reframe-remove"]').getAttribute("data-tip")).toBe(t("reframe.remove"));
  });

  it("framing: recomputed in the browser from the cached analysis, one undo step", async () => {
    const before = await keyX();
    const calls = detectedAt.length;
    await sec().locator('.rf-framing button[data-framing="tight"]').click();
    await expect.poll(async () => (await clipC()).reframe?.framing).toBe("tight");
    const c = await clipC();
    expect(c.transform.scale).toBe(1.75);
    expect(await keyX()).not.toBe(before);
    // The other keyframes stay; the target too.
    expect(c.keyframes?.opacity).toHaveLength(2);
    expect(c.reframe?.target?.t).toBe(1);
    expect(detectedAt.length).toBe(calls);
    await sec().locator('.rf-framing button.on[data-framing="tight"]').waitFor();
    await undo();
    expect((await clipC()).reframe?.framing).toBe("medium");
    expect(await keyX()).toBe(before);
    expect((await clipC()).transform.scale).toBe(1.3);
  });

  it("where the person sits: the Center switch and the vertical slider, from the cached analysis", async () => {
    const calls = detectedAt.length;
    const y0 = (await clipC()).transform.y;
    expect(await sec().locator('[data-act="reframe-center"]').isChecked()).toBe(false);
    expect(await sec().locator('[data-act="reframe-offset-reset"]').count()).toBe(0);
    // The frame lower: the picture higher.
    await sec().locator('[data-act="reframe-offset-y"]').evaluate((e) => {
      (e as HTMLInputElement).value = "10";
      e.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await expect.poll(async () => (await clipC()).reframe?.offset).toEqual({ x: 0, y: 0.1 });
    expect((await clipC()).transform.y!).toBeLessThan(y0!);
    await sec().locator('[data-act="reframe-offset-reset"]').click();
    await expect.poll(async () => (await clipC()).reframe?.offset).toBeUndefined();
    expect((await clipC()).transform.y).toBe(y0);
    // Automatic centring: the slider goes.
    await sec().locator('[data-act="reframe-center"]').check();
    await expect.poll(async () => (await clipC()).reframe?.center).toBe(true);
    await expect.poll(() => sec().locator('[data-act="reframe-offset-y"]').count()).toBe(0);
    await sec().locator('[data-act="reframe-center"]').uncheck();
    await expect.poll(async () => (await clipC()).reframe?.center).toBeUndefined();
    expect((await clipC()).transform.y).toBe(y0);
    expect(detectedAt.length).toBe(calls);
  });

  it("smoothness: live while dragged, one undo step on release, no new analysis", async () => {
    const before = await keyX();
    const calls = detectedAt.length;
    const r = (await sec().locator('[data-act="reframe-smooth"]').boundingBox())!;
    const y = r.y + r.height / 2;
    await page.mouse.move(r.x + r.width / 2, y);
    await page.mouse.down();
    for (let i = 1; i <= 8; i++) await page.mouse.move(r.x + r.width / 2 + (r.width / 2) * (i / 8), y, { steps: 2 });
    // Live: the keyframes follow while the slider is held (and the slider is still the same element).
    expect((await clipC()).reframe?.smoothness).toBeGreaterThan(0.9);
    expect(await keyX()).not.toBe(before);
    await page.mouse.up();
    await expect.poll(async () => sec().locator(".rf-val").textContent()).toBe("100%");
    const c = await clipC();
    expect(c.reframe?.smoothness).toBe(1);
    expect(detectedAt.length).toBe(calls);
    await undo();
    expect((await clipC()).reframe?.smoothness).toBe(0.5);
    expect(await keyX()).toBe(before);
    await expect.poll(async () => sec().locator(".rf-val").textContent()).toBe("50%");
  });

  it("a clip that changed is analysed again when a setting changes", async () => {
    // Longer than what was analysed (0–3 s): no cached track covers it.
    await page.evaluate(() => {
      const s = window.chrisCut.store;
      s.apply({ ...s.project, clips: s.project.clips.map((c) => (c.id === "c" ? { ...c, out: 4 } : c)) });
    });
    await page.locator('.insp .rf-sec[data-reframe="stale"]').waitFor({ timeout: 10_000 });
    expect(await sec().locator(".rf-state.error").getAttribute("data-tip")).toBe(t("reframe.stale"));
    const calls = detectedAt.length;
    await sec().locator('.rf-framing button[data-framing="wide"]').click();
    await page.locator('.insp .rf-sec[data-reframe="ready"]').waitFor({ timeout: 30_000 });
    expect(detectedAt.length).toBeGreaterThan(calls);
    expect(Math.max(...detectedAt.slice(calls))).toBeGreaterThan(3);
    await expect.poll(async () => (await clipC()).reframe?.framing).toBe("wide");
    expect((await clipC()).reframe?.target?.t).toBe(1);
  });

  it("a failed analysis shows a warning with retry; stop cancels a running one", async () => {
    let restore = await stashTracks();
    fail = true;
    // Nothing in the cache, so the (broken) detector runs.
    expect(await post({ target: { t: 2, box: personA(2).slice(0, 4) }, smoothness: 0.3, framing: "medium" })).toBe(202);
    await page.locator('.insp .rf-sec[data-reframe="error"]').waitFor({ timeout: 20_000 });
    expect(await sec().locator(".rf-state.error").getAttribute("data-tip")).toContain("detector broke");
    fail = false;
    await restore();
    // Retry with the clip's own settings (wide): the cached track is back, so it is reused.
    await sec().locator('[data-act="reframe-retry"]').click();
    await page.locator('.insp .rf-sec[data-reframe="ready"]').waitFor({ timeout: 20_000 });
    expect((await clipC()).reframe?.framing).toBe("wide");

    // A new analysis (nothing cached), stopped from the section.
    restore = await stashTracks();
    slow = true;
    expect(await post({ target: { t: 1, box: PERSON_B.slice(0, 4) }, smoothness: 0.5, framing: "tight" })).toBe(202);
    await page.locator('.insp .rf-sec[data-reframe="working"]').waitFor({ timeout: 10_000 });
    // Back before the stop: the states read after it see the cached track again.
    await restore();
    await sec().locator('[data-act="reframe-cancel"]').click();
    slow = false;
    await page.locator('.insp .rf-sec[data-reframe="ready"]').waitFor({ timeout: 20_000 });
    expect((await clipC()).reframe?.framing).toBe("wide");
  });

  it("remove: no reframe, no position keyframes, a plain cover; undo brings it back", async () => {
    await sec().locator('[data-act="reframe-remove"]').click();
    await expect.poll(() => sec().count()).toBe(0);
    const c = await clipC();
    expect(c.reframe).toBeUndefined();
    expect(c.keyframes?.x).toBeUndefined();
    expect(c.keyframes?.y).toBeUndefined();
    expect(c.keyframes?.opacity).toHaveLength(2);
    expect(c.transform).toMatchObject({ fit: "cover", scale: 1 });
    expect(c.transform.x).toBeUndefined();
    await undo();
    await page.locator('.insp .rf-sec[data-reframe="ready"]').waitFor({ timeout: 10_000 });
    expect((await clipC()).reframe?.framing).toBe("wide");
    expect(errors).toEqual([]);
  });
});

describe("first-run setup, step 3", () => {
  it("'Local models': auto reframe checked by default, the choice saved, finishing starts the download", async () => {
    const root = path.join(dir, "setup");
    const settings = await new UserSettings(path.join(root, "settings", "settings.json")).load();
    const calls: (string | undefined)[] = [];
    const setup = await startSetupServer({
      settings,
      agents: { dir: path.join(root, "agentes"), searchSystem: false, env: {}, home: path.join(root, "home") },
      agentAuthStatus: async () => ({ loggedIn: false }),
      reframeModel: { spec, fetch: modelFetch(calls), override: () => null },
    });
    const p = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const errs: string[] = [];
    p.on("pageerror", (e) => errs.push(e.message));
    try {
      await p.goto(`${setup.url}/onboarding.html?passo=desempenho`);
      const box = p.locator('[data-act="ob-reframe-model"]');
      await box.waitFor();
      expect(await box.isChecked()).toBe(true);
      expect(await p.locator(".ob-models h3").textContent()).toBe(t("reframe.localModels"));
      expect(await p.locator(".ob-model-name").first().textContent()).toBe(t("reframe.title"));
      expect(await p.locator(".ob-models .ii.info").first().getAttribute("data-tip")).toBe(t("onboarding.reframeTip"));
      await expect.poll(() => p.locator(".ob-model-size").first().textContent()).toBe("2 MB");
      // The footage search model, under it: offered, not pre-ticked (about 750 MB); the choice is saved at once.
      const footage = p.locator('[data-act="ob-footage-model"]');
      expect(await footage.isChecked()).toBe(false);
      expect(await p.locator(".ob-model-name").nth(1).textContent()).toBe(t("footage.title"));
      expect(await p.locator(".ob-models .ii.info").nth(1).getAttribute("data-tip")).toBe(t("footage.onboardingTip"));
      await expect.poll(() => p.locator(".ob-model-size").nth(1).textContent()).toBe("755 MB");
      await footage.check();
      await expect.poll(async () => (await new UserSettings(settings.file).load()).value.downloadFootageModel).toBe(true);
      await footage.uncheck();
      await expect.poll(async () => (await new UserSettings(settings.file).load()).value.downloadFootageModel).toBe(false);
      // The model that finds what is said by its meaning, under it: offered, not pre-ticked (about 345 MB).
      const meaning = p.locator('[data-act="ob-meaning-model"]');
      expect(await meaning.isChecked()).toBe(false);
      expect(await p.locator(".ob-model-name").nth(2).textContent()).toBe(t("meaning.title"));
      expect(await p.locator(".ob-models .ii.info").nth(2).getAttribute("data-tip")).toBe(t("meaning.onboardingTip"));
      await expect.poll(() => p.locator(".ob-model-size").nth(2).textContent()).toBe("345 MB");
      await meaning.check();
      await expect.poll(async () => (await new UserSettings(settings.file).load()).value.downloadMeaningModel).toBe(true);
      await meaning.uncheck();
      await expect.poll(async () => (await new UserSettings(settings.file).load()).value.downloadMeaningModel).toBe(false);
      // Unchecked: saved at once.
      await box.uncheck();
      await expect.poll(async () => (await new UserSettings(settings.file).load()).value.downloadReframeModel).toBe(false);
      await box.check();
      await expect.poll(async () => (await new UserSettings(settings.file).load()).value.downloadReframeModel).toBe(true);
      expect(calls).toHaveLength(0);
      // Skipping the rest finishes the setup: the model download starts.
      p.on("dialog", (d) => void d.accept());
      await p.locator("#skip").click();
      await expect.poll(async () => ((await (await fetch(`${setup.url}/api/settings/reframe-model`)).json()) as ReframeModelStatus).installed, { timeout: 20_000 }).toBe(true);
      expect(calls.length).toBeGreaterThan(0);
      expect(errs).toEqual([]);
    } finally {
      await p.close();
      await setup.close();
    }
  });
});
