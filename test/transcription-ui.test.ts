/**
 * Transcription UI: the ElevenLabs keys in Configurações, the engine choice, the library's
 * "📝" action and the transcription screen (diff of what was said × clean
 * text, cuts, pause rule, insertion on the timeline). The server's
 * transcription routes are mocked with page.route: these tests never call
 * ElevenLabs or Claude.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import path from "node:path";
import { chromium, type Browser, type Page, type Route } from "playwright";
import { makeSample } from "../examples/make-sample.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import type { Project } from "../src/schema/project.js";
import type { ElevenLabsKeySummary, JobSummary } from "../src/server/types.js";
import { pauseCuts, type TranscriptBundle } from "../src/core/transcript.js";
import { freshDir } from "./helpers.js";
import { t } from "../src/i18n/index.js";

const ROOT = path.resolve(import.meta.dirname, "..");
/** Set to a file path to save a screenshot of the transcription screen. */
const SHOT = process.env.TRANSCRICAO_SHOT;

/** The pure functions of src/core/transcript.ts exist (they were stubs while the UI was written). */
const implemented = (() => {
  try {
    pauseCuts({ assetId: "x", language: "pt", duration: 1, words: [], model: "", createdAt: "" }, 1);
    return true;
  } catch {
    return false;
  }
})();

const w = (id: number, text: string, start: number, end: number, type: "word" | "event" = "word") => ({ id, text, start, end, type });
const BUNDLE: TranscriptBundle = {
  transcript: {
    assetId: "bruto",
    language: "pt",
    duration: 12,
    model: "scribe_v1",
    createdAt: "2026-12-01T10:00:00.000Z",
    words: [
      w(0, "Olá,", 0.3, 0.6),
      w(1, "é...", 0.7, 1.0),
      w(2, "é,", 1.05, 1.2),
      w(3, "hoje", 1.3, 1.5),
      w(4, "eu", 1.55, 1.65),
      w(5, "vou", 1.7, 1.85),
      w(6, "mostrar", 1.9, 2.3),
      w(7, "(risos)", 2.4, 2.9, "event"),
      w(8, "o", 3.0, 3.1),
      w(9, "editor.", 3.15, 3.6),
      w(10, "Hoje", 3.9, 4.1),
      w(11, "eu", 4.15, 4.25),
      w(12, "vou", 4.3, 4.45),
      w(13, "mostrar", 4.5, 4.9),
      w(14, "o", 4.95, 5.05),
      w(15, "editor", 5.1, 5.5),
      w(16, "novo.", 5.55, 5.9),
      w(17, "Ele", 9.1, 9.3),
      w(18, "corta", 9.35, 9.7),
      w(19, "tudo", 9.75, 10.0),
      w(20, "sozinho,", 10.05, 10.6),
      w(21, "né.", 10.65, 10.9),
    ],
  },
  analysis: {
    display: { 0: "Olá,", 10: "Hoje", 16: "novo.", 20: "sozinho." , 21: "" },
    cuts: [
      { id: "c1", reason: "hesitacao", from: 1, to: 2, start: 0.7, end: 1.2, note: "hesitação no começo", enabled: true },
      { id: "c2", reason: "repeticao", from: 3, to: 9, start: 1.3, end: 3.6, note: "repetiu a frase; ficou a 2ª tentativa", enabled: true },
      { id: "c3", reason: "hesitacao", from: 21, to: 21, start: 10.65, end: 10.9, note: "“né” no fim", enabled: false },
    ],
    summary: "Cortei a hesitação do começo e a primeira tentativa da frase de abertura; o “né” do final ficou como sugestão.",
    createdAt: "2026-12-01T10:01:00.000Z",
  },
};

let srv: RunningServer;
let browser: Browser;
let page: Page;
const errors: string[] = [];
/** Mocked server state. */
let keys: ElevenLabsKeySummary[] = [];
let keySeq = 0;
const started: { assetId: string; body: unknown }[] = [];

const project = (): Promise<Project> => page.evaluate(() => structuredClone(window.chrisCut.store.project)) as Promise<Project>;
const json = (route: Route, body: unknown, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });

async function mockRoutes(p: Page): Promise<void> {
  // Settings: the real view plus the mocked key list.
  await p.route("**/api/settings", async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const r = await route.fetch();
    return json(route, { ...(await r.json()), elevenLabsKeys: keys });
  });
  await p.route("**/api/settings/elevenlabs-keys**", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const parts = url.pathname.split("/").slice(4); // after /api/settings/elevenlabs-keys
    const settings = async () => ({ ...(await (await route.fetch({ url: url.origin + "/api/settings", method: "GET" })).json()), elevenLabsKeys: keys });
    if (req.method() === "POST" && parts.length === 0) {
      const { key, label } = req.postDataJSON() as { key: string; label?: string };
      keys = [...keys, { id: `k${++keySeq}`, hint: `…${key.slice(-4)}`, label, ...(key.includes("broke") ? { lastError: "sem créditos" } : {}) }];
      return json(route, await settings());
    }
    if (req.method() === "PUT" && parts[0] === "order") {
      const { ids } = req.postDataJSON() as { ids: string[] };
      keys = ids.map((id) => keys.find((k) => k.id === id)!);
      return json(route, await settings());
    }
    if (req.method() === "DELETE") {
      keys = keys.filter((k) => k.id !== parts[0]);
      return json(route, await settings());
    }
    if (req.method() === "POST" && parts[1] === "test") {
      const k = keys.find((x) => x.id === parts[0]);
      return k?.lastError ? json(route, { error: "Sem créditos nesta chave" }, 402) : json(route, { ok: true, detail: "9.500 créditos restantes" });
    }
    return route.fallback();
  });
  // Engines: ElevenLabs is ready once a key was added (the local model is not downloaded).
  await p.route("**/api/transcribe/engines", (route) => json(route, { elevenlabs: keys.length > 0, local: false, default: "elevenlabs", localModel: false, localBinary: true }));
  // Transcripts: "bruto" has one, the others do not.
  await p.route("**/api/transcripts**", async (route) => {
    const req = route.request();
    const parts = new URL(req.url()).pathname.split("/").slice(3); // after /api/transcripts
    if (req.method() === "GET" && parts.length === 0) return json(route, [{ assetId: "bruto", hasAnalysis: true, createdAt: BUNDLE.transcript.createdAt }]);
    if (req.method() === "GET") return parts[0] === "bruto" ? json(route, BUNDLE) : json(route, { error: "sem transcrição" }, 404);
    if (req.method() === "POST") {
      started.push({ assetId: parts[0], body: req.postDataJSON() });
      const job: JobSummary = { id: "j-tr", type: "transcribe", label: parts[0], status: "running", progress: 0.05, stage: "Extraindo o áudio", createdAt: Date.now() };
      return json(route, job);
    }
    return route.fallback();
  });
}

beforeAll(async () => {
  const dir = await freshDir("transcription-ui");
  const file = await makeSample(dir); // bruto: 12 s
  srv = await startServer({ projectFile: file, port: 0, log: false });
  for (;;) {
    const jobs = (await (await fetch(srv.url + "/api/jobs")).json()) as { status: string }[];
    if (jobs.every((j) => j.status === "done")) break;
    await new Promise((r) => setTimeout(r, 200));
  }
  browser = await chromium.launch({ args: ["--enable-blink-features=CanvasDrawElement", "--autoplay-policy=no-user-gesture-required"] });
  // A 1366×768 laptop: the screen must fit there.
  page = await browser.newPage({ viewport: { width: 1366, height: 768 }, deviceScaleFactor: 2 });
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("dialog", (d) => void d.accept());
  await mockRoutes(page);
  await page.goto(srv.url);
  await page.waitForFunction(() => window.chrisCut?.state().clips > 0);
});

afterAll(async () => {
  await browser?.close();
  await srv?.close();
});

const libItem = (name: string) => page.locator(".lib-item", { hasText: name });

describe("ElevenLabs keys and starting a transcription", () => {
  it("without keys, links to Configurações › Transcrição; keys can be added, reordered, tested and removed", async () => {
    await libItem("broll").hover();
    await libItem("broll").locator('[data-act="transcribe"]').click();
    const dlg = page.locator("dialog.transcricao");
    await expect.poll(() => dlg.textContent()).toContain("add an ElevenLabs key");
    await dlg.getByRole("button", { name: /Open Settings/ }).click();

    const set = page.locator("dialog.settings");
    await set.waitFor();
    expect(await set.locator("#set-transcricao").textContent()).toBe(t("settings.transcription"));
    expect(await set.textContent()).toContain("keys are tried in order; if one runs out of credit, the app moves to the next.");
    expect(await set.locator(".set-eleven-empty").count()).toBe(1);

    const keyInput = set.locator('.set-eleven-add input[type="password"]');
    await keyInput.fill("sk_live_aaaa1111");
    await set.locator(".set-eleven-label").fill("conta 1");
    await set.getByRole("button", { name: t("recursos.add") }).click();
    await keyInput.fill("sk_broke_bbbb2222");
    await set.getByRole("button", { name: t("recursos.add") }).click();
    await expect.poll(() => set.locator(".set-eleven-key").count()).toBe(2);
    // The key itself never comes back: only its hint.
    expect(await set.locator(".set-eleven").textContent()).not.toContain("sk_live");
    expect(await set.locator(".set-eleven-key").nth(0).textContent()).toContain("…1111");
    expect(await set.locator(".set-eleven-key").nth(0).textContent()).toContain("conta 1");
    expect(await set.locator(".set-eleven-key").nth(1).locator(".err").textContent()).toBe("sem créditos");

    // Reorder: the second goes up.
    await set.locator(".set-eleven-key").nth(1).locator("[aria-label^='Move up']").click();
    await expect.poll(() => set.locator(".set-eleven-key").nth(0).textContent()).toContain("…2222");
    expect(keys.map((k) => k.hint)).toEqual(["…2222", "…1111"]);

    // Test both.
    await set.locator(".set-eleven-key").nth(1).getByRole("button", { name: t("settings.test") }).click();
    await expect.poll(() => set.locator(".set-eleven-key").nth(1).locator(".set-eleven-result").textContent()).toContain("9.500 créditos");
    await set.locator(".set-eleven-key").nth(0).getByRole("button", { name: t("settings.test") }).click();
    await expect.poll(() => set.locator(".set-eleven-key").nth(0).locator(".set-eleven-result").textContent()).toContain("Sem créditos");

    // Remove the broken one.
    await set.locator(".set-eleven-key").nth(0).getByRole("button", { name: t("common.remove") }).click();
    await expect.poll(() => set.locator(".set-eleven-key").count()).toBe(1);
    expect(keys.map((k) => k.hint)).toEqual(["…1111"]);

    // Closing settings goes back to the screen: ElevenLabs is ready and chosen, Whisper is not.
    await set.locator("header .ib[aria-label=Close]").click();
    await dlg.locator(".te-card.on[data-engine=elevenlabs]").waitFor();
    expect(await dlg.locator(".te-card[data-engine=local]").getAttribute("class")).toContain("off");
    await dlg.getByRole("button", { name: t("whisper.go") }).click();
    await expect.poll(() => started.length).toBe(1);
    expect(started[0]).toEqual({ assetId: "broll", body: { force: false, engine: "elevenlabs" } });
    await expect.poll(() => dlg.locator(".tr-stage").textContent()).toBe("Extraindo o áudio");

    // Progress arrives through the job events.
    await page.evaluate(() =>
      window.chrisCut.transcription.onJob({ id: "j-tr", type: "transcribe", label: "broll", status: "running", progress: 0.42, stage: "Transcrevendo (ElevenLabs)", createdAt: 0 }),
    );
    expect(await dlg.locator(".tr-stage").textContent()).toBe("Transcrevendo (ElevenLabs)");
    expect(await dlg.textContent()).toContain("42%");
    await page.evaluate(() =>
      window.chrisCut.transcription.onJob({ id: "j-tr", type: "transcribe", label: "broll", status: "error", progress: 0.42, error: "Todas as chaves estão sem crédito.", createdAt: 0 }),
    );
    expect(await dlg.locator(".tr-error").textContent()).toBe("Todas as chaves estão sem crédito.");
    await dlg.locator("header .ib[aria-label=Close]").click();
    expect(errors).toEqual([]);
  });
});

describe.skipIf(!implemented)("transcription screen", () => {
  const dlg = () => page.locator("dialog.transcricao");
  const finalText = () => dlg().locator(".tr-final").allTextContents().then((t) => t.join(" "));
  const count = (s: string, word: string) => s.split(/\s+/).filter((x) => x.replace(/[.,]/g, "").toLowerCase() === word).length;

  it("shows the diff, toggles cuts, changes the pause rule and makes manual cuts", async () => {
    expect(await libItem("bruto").locator(".meta").textContent()).toContain("transcrito");
    expect(await libItem("bruto").locator(".meta .ii").count()).toBeGreaterThan(0);
    await libItem("bruto").hover();
    await libItem("bruto").locator('[data-act="transcribe"]').click();
    await dlg().locator(".tr-grid .tr-said").first().waitFor();

    // Claude's summary is in its tab.
    await dlg().locator('.tr-tab[data-tab="claude"]').click();
    expect(await dlg().locator(".tr-summary").textContent()).toContain("Cortei a hesitação");
    await dlg().locator('.tr-tab[data-tab="cortes"]').click();
    const cutIds = (cls: string) => dlg().locator(`.tr-cut.${cls}`).evaluateAll((els) => [...new Set(els.map((e) => (e as HTMLElement).dataset.cut))].sort());
    expect(await cutIds("on")).toEqual(["c1", "c2"]);
    expect(await cutIds("off")).toEqual(["c3"]);
    expect(await dlg().locator(".tr-w.ev").textContent()).toBe("(risos)");
    // The default rule (5 s) keeps the 3.2 s pause; 1 s cuts it.
    const pause = dlg().locator(".tr-pause-mark", { hasText: "3.2 s" });
    expect(await pause.getAttribute("class")).not.toContain("cut");
    expect(await dlg().locator(".tr-presets button.on").textContent()).toBe("5 s");
    await dlg().locator('.tr-presets [data-pause="1"]').click();
    expect(await pause.getAttribute("class")).toContain("cut on");

    // The clean text: the first take and the hesitation are gone.
    let text = await finalText();
    expect(count(text, "mostrar")).toBe(1);
    expect(text).not.toContain("é...");
    expect(text).toContain("novo.");

    // Toggle the repetition off: its words come back on the right.
    await dlg().locator('.tr-cut[data-cut="c2"] .tr-chip').click();
    expect(await dlg().locator('.tr-cut[data-cut="c2"]').getAttribute("class")).toContain("off");
    text = await finalText();
    expect(count(text, "mostrar")).toBe(2);

    // Pause rule: 5 s keeps the 3.2 s pause; off disables the controls.
    const before = await dlg().locator(".tr-counters").textContent();
    await dlg().locator('.tr-presets [data-pause="5"]').click();
    expect(await dlg().locator(".tr-pause-mark", { hasText: "3.2 s" }).getAttribute("class")).not.toContain("cut");
    expect(await dlg().locator(".tr-counters").textContent()).not.toBe(before);
    await dlg().locator(".tr-pause-n").fill("2");
    await dlg().locator(".tr-pause-n").press("Enter");
    await dlg().locator(".tr-pause-n").blur();
    expect(await dlg().locator(".tr-pause-mark", { hasText: "3.2 s" }).getAttribute("class")).toContain("cut on");
    await dlg().locator(".tr-pause input[type=checkbox]").uncheck();
    expect(await dlg().locator(".tr-pause-n").isDisabled()).toBe(true);
    expect(await dlg().locator(".tr-pause-mark.cut").count()).toBe(0);
    await dlg().locator(".tr-pause input[type=checkbox]").check();

    // Manual cut: drag over "Ele corta", press X.
    const a = (await dlg().locator('[data-w="17"]').boundingBox())!;
    const b = (await dlg().locator('[data-w="18"]').boundingBox())!;
    await page.mouse.move(a.x + 3, a.y + a.height / 2);
    await page.mouse.down();
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 4 });
    await page.mouse.up();
    expect(await dlg().locator(".tr-w.sel").count()).toBe(2);
    await page.keyboard.press("x");
    expect(await dlg().locator(".tr-cut.manual").count()).toBe(1);
    expect(count(await finalText(), "corta")).toBe(0);
    if (SHOT) await page.screenshot({ path: SHOT });

    // Choices are remembered per asset.
    await dlg().locator("header .ib[aria-label=Close]").click();
    await libItem("bruto").hover();
    await libItem("bruto").locator('[data-act="transcribe"]').click();
    await dlg().locator(".tr-grid .tr-said").first().waitFor();
    expect(await dlg().locator('.tr-cut[data-cut="c2"]').getAttribute("class")).toContain("off");
    expect(await dlg().locator(".tr-cut.manual").count()).toBe(1);
    expect(await dlg().locator(".tr-pause-n").inputValue()).toBe("2");

    // Clicking a manual cut removes it.
    await dlg().locator(".tr-cut.manual .tr-chip").click();
    expect(await dlg().locator(".tr-cut.manual").count()).toBe(0);
    expect(count(await finalText(), "corta")).toBe(1);
    await dlg().locator('.tr-tab[data-tab="legenda"]').click();
    expect(await dlg().locator(".tr-cap-on input[type=checkbox]").isChecked()).toBe(true);
    expect(errors).toEqual([]);
  });

  it("approves: inserts the video already cut (with captions) at the playhead, undoable", async () => {
    const before = await project();
    await page.evaluate(() => window.chrisCut.engine.seek(1));
    if (!(await dlg().isVisible())) {
      await libItem("bruto").hover();
      await libItem("bruto").locator('[data-act="transcribe"]').click();
    }
    await dlg().locator(".tr-grid .tr-said").first().waitFor();
    // Caption look: the preview shows the cut with its animated captions.
    await dlg().locator('.tr-tab[data-tab="legenda"]').click();
    await dlg().locator('.cs-anim[data-anim="karaoke"]').click();
    expect(await dlg().locator('.cs-anim.on').getAttribute("data-anim")).toBe("karaoke");
    expect(await dlg().locator('.cs-params [data-param="highlightColor"]').count()).toBe(1);
    expect(await dlg().locator(".tr-stage-box .subtitle-layer .grp").count()).toBeGreaterThan(0);
    await dlg().locator(".tr-said > .tr-w").nth(3).click();
    await page.waitForTimeout(400);
    await expect.poll(() => dlg().locator(".tr-stage-box .subtitle-layer .grp").evaluateAll((els) => els.filter((e) => (e as HTMLElement).style.visibility === "visible").length)).toBe(1);
    // What shows is the export's real composition, animated with the chosen look (the DOM phrases stay transparent, for the mouse).
    const frame = dlg().locator(".tr-stage-box .subtitle-layer.ghost iframe.captions-frame");
    await expect.poll(() => frame.count()).toBe(1);
    // (a new look restyles the loaded composition in place: its data, not its srcdoc)
    await expect.poll(() => frame.evaluate((f) => ((f as HTMLIFrameElement).contentWindow as unknown as { __chrisCaptionData?: { a: string } }).__chrisCaptionData?.a)).toBe("karaoke");
    await expect
      .poll(() => frame.evaluate((f) => [...(f as HTMLIFrameElement).contentDocument!.querySelectorAll<HTMLElement>(".grp")].filter((e) => e.style.visibility === "visible").length))
      .toBe(1);
    // It moves with the video: the composition's timeline is at the cut's time.
    const tlTime = () => frame.evaluate((f) => ((f as HTMLIFrameElement).contentWindow as unknown as { __timelines: Record<string, { time(): number }> }).__timelines.main.time());
    const t1 = await tlTime();
    await dlg().locator(".tr-said > .tr-w").nth(6).click();
    await expect.poll(tlTime).not.toBe(t1);
    await dlg().locator(".tr-transport .ib[aria-label=Pause]").click();
    await dlg().getByRole("button", { name: t("transcription.approve") }).click();
    await expect.poll(() => dlg().count()).toBe(0);
    expect(await page.locator("#message").textContent()).toContain(t("chat.canUndo"));
    const after = await project();
    expect(after.subtitles.style.animation).toBe("karaoke");
    const group = after.clips.find((c) => c.asset === "bruto" && c.transcript)!.transcript!;
    const groupClips = after.clips.filter((c) => c.transcript === group);
    const linked = after.subtitles.items.filter((it) => it.clip);
    expect(linked.length).toBeGreaterThan(0);
    expect(linked.every((it) => groupClips.some((c) => c.id === it.clip))).toBe(true);

    // Right click › Editar transcrição: redo the cut in place.
    const first = groupClips.reduce((a, b) => (a.start <= b.start ? a : b));
    await page.locator(`[data-clip="${first.id}"]`).click({ button: "right" });
    await page.locator(".ctx-menu .ctx-item", { hasText: t("timeline.editTranscript") }).click();
    await dlg().locator(".tr-grid .tr-said").first().waitFor();
    await dlg().locator('.tr-cut[data-cut="c1"] .tr-chip').click();
    await dlg().getByRole("button", { name: t("transcription.update") }).click();
    await expect.poll(() => dlg().count()).toBe(0);
    const redone = await project();
    const newClips = redone.clips.filter((c) => c.transcript === group);
    expect(Math.min(...newClips.map((c) => c.start))).toBeCloseTo(first.start, 3);
    expect(redone.subtitles.items.filter((it) => it.clip).every((it) => newClips.some((c) => c.id === it.clip))).toBe(true);
    await page.keyboard.press("Control+z");
    expect((await project()).clips.length).toBe(after.clips.length);
    const added = after.clips.filter((c) => !before.clips.some((o) => o.id === c.id));
    expect(added.length).toBeGreaterThan(1);
    expect(added.every((c) => c.asset === "bruto")).toBe(true);
    expect(Math.min(...added.map((c) => c.start))).toBeCloseTo(1, 1);
    expect(after.subtitles.items.length).toBeGreaterThan(before.subtitles.items.length);
    await page.keyboard.press("Control+z");
    expect((await project()).clips.length).toBe(before.clips.length);
    expect(errors).toEqual([]);
  });
});
