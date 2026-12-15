/**
 * The local transcription engine in the interface, on the real server: the
 * "no engine ready" warning (in the file's place on the Text screen) and its
 * button to Settings › Transcription, the
 * Whisper model there (download with progress, pause and resume, default
 * engine, removal) from a FAKE model server, and the engine cards
 * (transcribe-engine.ts) starting a real job through a FAKE whisper-cli.
 * Never downloads the real model nor calls ElevenLabs or Claude.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHash, randomBytes } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright";
import { makeSample } from "../examples/make-sample.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import { UserSettings } from "../src/server/settings.js";
import type { SettingsView } from "../src/server/types.js";
import { fakeAgent } from "./fake-agent.js";
import { freshDir } from "./helpers.js";
import { t } from "../src/i18n/index.js";

const FAKE_WHISPER = path.join(path.dirname(fileURLToPath(import.meta.url)), "fake-whisper.mjs");
const MODEL = randomBytes(192 * 1024);

/** A slow fake model server with Range requests (so the download can be watched and paused). */
let modelSrv: http.Server;
let modelUrl = "";
/** While set, the server stops halfway through the file (the test pauses there however busy the machine is). */
let holdHalf = false;
function startModelServer(): Promise<void> {
  modelSrv = http.createServer((req, res) => {
    const m = /^bytes=(\d+)-$/.exec(req.headers.range ?? "");
    const from = m ? Number(m[1]) : 0;
    const body = MODEL.subarray(from);
    res.writeHead(m ? 206 : 200, { "content-length": String(body.length) });
    let at = 0;
    const tick = () => {
      if (res.destroyed) return;
      if (at >= body.length) return void res.end();
      if (holdHalf && from + at >= MODEL.length / 2) return void setTimeout(tick, 30);
      res.write(body.subarray(at, at + 4096));
      at += 4096;
      setTimeout(tick, 30);
    };
    tick();
  });
  return new Promise((r) => modelSrv.listen(0, "127.0.0.1", () => ((modelUrl = `http://127.0.0.1:${(modelSrv.address() as AddressInfo).port}`), r())));
}

const agent = fakeAgent();
let srv: RunningServer;
let browser: Browser;
let page: Page;
const errors: string[] = [];

beforeAll(async () => {
  const dir = await freshDir("transcribe-engine-ui");
  await startModelServer();
  process.env.CHRIS_WHISPER = FAKE_WHISPER;
  const file = await makeSample(path.join(dir, "proj"));
  const settings = await new UserSettings(path.join(dir, "user", "settings.json")).load();
  srv = await startServer({
    projectFile: file,
    port: 0,
    log: false,
    settings,
    agentQuery: agent.query,
    whisper: {
      dir: path.join(dir, "models"),
      spec: { name: "test-q5_0", file: "ggml-test.bin", url: `${modelUrl}/model.bin`, sha1: createHash("sha1").update(MODEL).digest("hex"), size: MODEL.length },
      fetch: (url, init) => fetch(url, init),
    },
  });
  for (;;) {
    const jobs = (await (await fetch(srv.url + "/api/jobs")).json()) as { status: string }[];
    if (jobs.every((j) => j.status === "done")) break;
    await new Promise((r) => setTimeout(r, 200));
  }
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("dialog", (d) => void d.accept());
  await page.goto(srv.url);
  await page.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 90_000 });
});

afterAll(async () => {
  await browser?.close();
  await srv?.close();
  modelSrv?.close();
  delete process.env.CHRIS_WHISPER;
});

const libItem = (name: string) => page.locator(".lib-item", { hasText: name });
const settingsView = async () => (await (await fetch(srv.url + "/api/settings")).json()) as SettingsView;

describe("local transcription engine (Whisper)", () => {
  it("with no engine ready, warns and opens Settings at Transcription, where the model is downloaded, paused, resumed and set as default", async () => {
    await libItem("bruto").hover();
    await libItem("bruto").locator('[data-act="transcribe"]').click();
    // The Text screen opens; the choice shows where the file's words will be.
    const place = page.locator('section.pending[data-asset="bruto"]');
    await place.locator(".te-none").waitFor();
    expect(await place.locator(".te-warn").textContent()).toBe(t("whisper.none"));
    expect(await place.locator(".te-card").count()).toBe(0);
    await place.getByRole("button", { name: t("transcription.openSettings") }).click();

    const set = page.locator("dialog.settings");
    await set.waitFor();
    expect(await set.locator(".set-nav-item.on").getAttribute("data-sec")).toBe("transcricao");
    const panel = set.locator(".wh-panel");
    const state = panel.locator(".wh-state");
    expect(await state.getAttribute("data-state")).toBe("none");
    expect(await state.textContent()).toBe(t("whisper.stateNone"));
    // Actions are icon buttons with tooltips.
    const download = panel.locator('[data-act="whisper-download"]');
    expect(await download.getAttribute("data-tip")).toBe(t("whisper.download", { size: "0 MB" }));
    expect(await download.textContent()).toBe("");

    // Download: a spinner with %, then pause; the part is kept.
    holdHalf = true;
    await download.click();
    await expect.poll(() => state.getAttribute("data-state")).toBe("downloading");
    await expect.poll(async () => Number((await state.textContent())?.replace(/\D/g, "") || 0)).toBeGreaterThan(0);
    expect(await panel.locator(".state-badge.working").count()).toBe(1);
    expect(await panel.locator('[data-act="whisper-download"]').isVisible()).toBe(false);
    expect(await panel.locator('[data-act="whisper-remove"]').isVisible()).toBe(false);
    await panel.locator('[data-act="whisper-cancel"]').click();
    await expect.poll(() => state.getAttribute("data-state")).toBe("partial");
    expect(await state.textContent()).toMatch(/^Paused at \d+%$/);
    expect(await panel.locator('[data-act="whisper-download"]').getAttribute("data-tip")).toBe(t("whisper.resume"));

    // Resume to the end.
    holdHalf = false;
    await panel.locator('[data-act="whisper-download"]').click();
    await expect.poll(() => state.getAttribute("data-state"), { timeout: 20_000 }).toBe("installed");
    expect(await panel.locator(".state-badge.ready").count()).toBe(1);
    await expect.poll(() => set.locator(".set-status").textContent()).toBe(t("whisper.downloaded"));
    expect(await panel.locator('[data-act="whisper-remove"]').isVisible()).toBe(true);
    expect(await panel.locator('[data-act="whisper-download"]').isVisible()).toBe(false);

    // The default engine is stored in the settings.
    await panel.locator("select.set-engine").selectOption("local");
    await expect.poll(async () => (await settingsView()).transcribeEngine).toBe("local");
    await panel.locator("select.set-engine").selectOption("elevenlabs");
    await expect.poll(async () => (await settingsView()).transcribeEngine).toBe("elevenlabs");
    await set.locator("header .ib[aria-label=Close]").click();
  });

  it("closing Settings brings back the engine cards in place; Local is ready and transcribes with Whisper", async () => {
    const dlg = page.locator('section.pending[data-asset="bruto"]');
    await dlg.locator(".te-choose:not(.te-none)").waitFor();
    const eleven = dlg.locator(".te-card[data-engine=elevenlabs]");
    const local = dlg.locator(".te-card[data-engine=local]");
    expect(await eleven.getAttribute("class")).toContain("off");
    expect(await eleven.getAttribute("data-tip")).toBe(t("whisper.elevenOff"));
    expect(await local.getAttribute("class")).toContain("on");
    expect(await local.getAttribute("data-tip")).toBe(t("whisper.localCardTip"));
    expect(await local.textContent()).toBe(t("whisper.engineLocal"));

    agent.script.push([{ text: "", structured: { display: [], cuts: [], summary: "" } }]);
    await dlg.getByRole("button", { name: t("whisper.go") }).click();
    // The words take the file's place.
    await expect.poll(() => page.locator(".script-text").first().textContent(), { timeout: 30_000 }).toContain("pessoal");
    expect(await page.locator('section.pending[data-asset="bruto"]').count()).toBe(0);
    expect(await page.evaluate(() => localStorage.getItem("chriscut.transcribeEngine"))).toBe("local");
  });

  it("an engine card that is not ready leads to Settings; removing the model there leaves no engine", async () => {
    // Transcribe bruto again (the toolbar, with the cursor on its words): the cards, under the toolbar; the ElevenLabs card opens Settings.
    await page.locator(".script-text .w").first().click();
    await page.locator('[data-act="text-retranscribe"]').click();
    const pop = page.locator(".script-engine-pop");
    await pop.locator(".te-card[data-engine=elevenlabs]").click();
    const set = page.locator("dialog.settings");
    await set.waitFor();
    expect(await set.locator(".set-nav-item.on").getAttribute("data-sec")).toBe("transcricao");
    await set.locator('.wh-panel [data-act="whisper-remove"]').click();
    await expect.poll(() => set.locator(".wh-panel .wh-state").getAttribute("data-state")).toBe("none");
    await set.locator("header .ib[aria-label=Close]").click();
    // Back on the screen (the transcript is still there): asked again, there is no engine now.
    await page.locator(".script-engine-pop .te-none").waitFor();
    expect(await page.locator(".script-text").first().textContent()).toContain("pessoal");
    await page.locator(".script-engine-pop .script-pop-x").click();
    expect(errors).toEqual([]);
  });
});
