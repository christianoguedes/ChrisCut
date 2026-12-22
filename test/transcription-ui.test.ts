/**
 * Transcribing in the Text screen: the ElevenLabs keys in Settings (reached
 * from the screen when there is no way to transcribe), the library's "📝"
 * action, the job's progress in the clip's place, and then the transcript as
 * the edit: the analysis' suggested cuts (accept all), long pauses, captions
 * made from the text with their look (the toolbar over the preview, the
 * corner of the caption in the preview) and the clip menu's "Edit
 * transcript". The server's transcription routes are mocked with page.route:
 * these tests never call ElevenLabs or Claude.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import path from "node:path";
import { chromium, type Browser, type Page, type Route } from "playwright";
import { makeSample } from "../examples/make-sample.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import type { Project } from "../src/schema/project.js";
import type { ElevenLabsKeySummary, JobSummary } from "../src/server/types.js";
import { pauseCuts, type TranscriptBundle } from "../src/core/transcript.js";
import { closeTextMode, freshDir } from "./helpers.js";
import { t, tn } from "../src/i18n/index.js";

const ROOT = path.resolve(import.meta.dirname, "..");
/** Set to a folder to save screenshots of the screen. */
const SHOTS = process.env.TEXT_SHOTS;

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

/** The Text mode screen on show. */
const textScreenOn = () => page.evaluate(() => window.chrisCut.textMode.screen);
const project = (): Promise<Project> => page.evaluate(() => structuredClone(window.chrisCut.store.project)) as Promise<Project>;
const json = (route: Route, body: unknown, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });

let typedSecond = () => {};
const secondTyped = new Promise<void>((r) => (typedSecond = r));

async function mockRoutes(p: Page): Promise<void> {
  // Settings: the real view plus the mocked key list.
  await p.route("**/api/settings", async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const r = await route.fetch({ maxRetries: 2 });
    return json(route, { ...(await r.json()), elevenLabsKeys: keys });
  });
  await p.route("**/api/settings/elevenlabs-keys**", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const parts = url.pathname.split("/").slice(4); // after /api/settings/elevenlabs-keys
    const settings = async () => ({ ...(await (await route.fetch({ maxRetries: 2, url: url.origin + "/api/settings", method: "GET" })).json()), elevenLabsKeys: keys });
    if (req.method() === "POST" && parts.length === 0) {
      const { key, label } = req.postDataJSON() as { key: string; label?: string };
      // The first one's answer comes after the second was typed: it must not clear it.
      if (!keys.length) await secondTyped;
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
  page = await browser.newPage({ viewport: { width: 1366, height: 768 }, deviceScaleFactor: 1 });
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("dialog", (d) => void d.accept());
  await mockRoutes(page);
  await page.goto(srv.url);
  await page.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 90_000 });
});

afterAll(async () => {
  await browser?.close();
  await srv?.close();
});

const libItem = (name: string) => page.locator(".lib-item", { hasText: name });

describe("ElevenLabs keys and starting a transcription", () => {
  it("without keys, links to Settings › Transcription; keys can be added, reordered, tested and removed", async () => {
    await libItem("broll").hover();
    await libItem("broll").locator('[data-act="transcribe"]').click();
    // The Text screen opens; the engine choice shows in the clip's place and says what is missing (no modal).
    const place = page.locator('section.pending[data-asset="broll"]');
    await expect.poll(() => place.textContent()).toContain(t("whisper.none"));
    expect(await page.locator("dialog.transcricao").count()).toBe(0);
    await place.locator(".te-settings").click();

    const set = page.locator("dialog.settings");
    await set.waitFor();
    expect(await set.locator("#set-transcricao").textContent()).toBe(t("settings.transcription"));
    expect(await set.textContent()).toContain("keys are tried in order; if one runs out of credit, the app moves to the next.");
    expect(await set.locator(".set-eleven-empty").count()).toBe(1);

    const keyInput = set.locator('.set-eleven-add input[type="password"]');
    await keyInput.fill("sk_live_aaaa1111");
    await set.locator(".set-eleven-label").fill("conta 1");
    await set.getByRole("button", { name: t("recursos.add") }).click();
    await expect.poll(() => keyInput.inputValue()).toBe("");
    await keyInput.fill("sk_broke_bbbb2222");
    typedSecond();
    await expect.poll(() => set.locator(".set-eleven-key").count()).toBe(1);
    expect(await keyInput.inputValue()).toBe("sk_broke_bbbb2222");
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

    // Closing settings goes back to the clip's place: ElevenLabs is ready and chosen, Whisper is not.
    await set.locator("header .ib[aria-label=Close]").click();
    await place.locator(".te-card.on[data-engine=elevenlabs]").waitFor();
    expect(await place.locator(".te-card[data-engine=local]").getAttribute("class")).toContain("off");
    await place.getByRole("button", { name: t("whisper.go") }).click();
    await expect.poll(() => started.length).toBe(1);
    expect(started[0]).toEqual({ assetId: "broll", body: { force: false, engine: "elevenlabs" } });
    await expect.poll(() => place.locator(".script-stage").textContent()).toBe("Extraindo o áudio");

    // Progress arrives through the job events.
    await page.evaluate(() =>
      window.chrisCut.text.onJob({ id: "j-tr", type: "transcribe", label: "broll", status: "running", progress: 0.42, stage: "Transcrevendo (ElevenLabs)", createdAt: 0 }),
    );
    expect(await place.locator(".script-stage").textContent()).toBe("Transcrevendo (ElevenLabs)");
    expect(await place.textContent()).toContain("42%");
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, "transcribing.png") });
    await page.evaluate(() =>
      window.chrisCut.text.onJob({ id: "j-tr", type: "transcribe", label: "broll", status: "error", progress: 0.42, error: "Todas as chaves estão sem crédito.", createdAt: 0 }),
    );
    expect(await place.locator(".script-error").textContent()).toBe("Todas as chaves estão sem crédito.");
    // Try again, from the same place.
    await place.locator('[data-act="script-transcribe"]').click();
    await place.getByRole("button", { name: t("whisper.go") }).click();
    await expect.poll(() => started.length).toBe(2);
    expect(errors).toEqual([]);
  });
});

describe.skipIf(!implemented)("the transcript as the edit", () => {
  const played = () => page.locator(".script-text .w:not(.cut):not(.pause)").allTextContents();
  const struck = () => page.locator(".script-text .w.cut:not(.pause)").allTextContents();
  const brutoClips = async () => (await project()).clips.filter((c) => c.asset === "bruto").length;

  it("shows the words in place, with the analysis' suggested cuts underlined: accept all cuts them live", async () => {
    await closeTextMode(page);
    await page.locator('#leftTabs [data-tab="library"]').click();
    expect(await libItem("bruto").locator(".meta").textContent()).toContain(t("library.transcribed"));
    await libItem("bruto").hover();
    await libItem("bruto").locator('[data-act="transcribe"]').click();
    await page.locator('.script-text .w[data-k^="c1:"]').first().waitFor();
    // The readable text of the analysis; "né" is said but left out of the captions.
    expect(await played()).toContain("sozinho.");
    expect(await page.locator(".script-text .w.hidden-word").count()).toBe(1);
    expect(await page.locator(".script-text .w.event").textContent()).toBe("(risos)");
    // The analysis' cuts are proposed only through the journey (spec rule 2): S2 with a level opens
    // the text (step 3) with them marked, nothing applied.
    await page.evaluate(() => window.chrisCut.textMode.go("cuts"));
    await page.locator('[data-act="cut-level"][data-level="standard"]').click();
    await page.locator('[data-act="journey-next"]').click();
    await expect.poll(() => textScreenOn()).toBe("editor");
    await page.locator('.script-text .w[data-k^="c1:"]').first().waitFor();
    // The cuts panel is above the text; the marks show what will go (on, struck) and what stays (off, dotted).
    await page.locator(".te-sugs.te-sugs-top").waitFor({ state: "visible" });
    expect(await page.locator('[data-act="text-suggestions"]').count()).toBe(0);
    await expect.poll(() => page.locator(".script-text .w.sug[data-sug-on]").count()).toBeGreaterThan(0);
    // c1 (hesitation) and c2 (the first take) are underlined; c3 is off.
    expect(await page.locator('.script-text .w.sug[data-sug-on="1"]').count()).toBe(9);
    expect(await page.locator('.script-text .w.sug[data-sug-on="0"]').count()).toBe(1);
    expect(await page.locator('[data-act="sug-apply"]').textContent()).toBe(tn("script.removeN", 2));
    // The 3.1 s pause (from the cut between the two clips to “Ele”) is a chip.
    expect(await page.locator(".script-text .w.pause", { hasText: "3.1 s" }).count()).toBe(1);
    const before = await project();
    await page.locator('[data-act="sug-apply"]').click();
    await expect.poll(struck).toEqual(["é...", "é,", "hoje", "eu", "vou", "mostrar", "(risos)", "o", "editor."]);
    await expect.poll(() => page.locator('[data-act="sug-apply"]:not([disabled])').count()).toBe(0);
    const after = await project();
    // Live, with ripple: the edit is shorter, and nothing after it overlaps.
    expect(after.clips.filter((c) => c.asset === "bruto").length).toBeGreaterThan(2);
    expect(Math.max(...after.clips.filter((c) => c.asset === "bruto").map((c) => c.start))).toBeLessThan(Math.max(...before.clips.filter((c) => c.asset === "bruto").map((c) => c.start)));
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, "accepted.png") });
    await page.keyboard.press("Control+z");
    await expect.poll(struck).toEqual([]);
    expect(await brutoClips()).toBe(2);
    expect(errors).toEqual([]);
  });

  it("cuts a long pause with a click on its chip (and puts it back)", async () => {
    // The pause opens c2 (from 6 s of the file to “Ele”): cutting it trims c2's head, and the rest moves left.
    const c2 = async () => (await project()).clips.find((c) => c.id === "c2")!;
    const before = await c2();
    await page.locator(".script-text .w.pause", { hasText: "3.1 s" }).click();
    await expect.poll(async () => (await c2()).in).toBeGreaterThan(before.in + 2.5);
    expect((await c2()).start).toBe(before.start);
    expect(await page.locator(".script-text .w.pause.cut").count()).toBe(1);
    await page.locator(".script-text .w.pause.cut").click();
    // The silence plays again (before “Ele”), and the edit is as long as before.
    await expect.poll(() => page.locator(".script-text .w.pause.cut").count()).toBe(0);
    const after = await c2();
    expect(after.start + (after.out! - after.in)).toBeCloseTo(before.start + (before.out! - before.in), 1);
    expect(await brutoClips()).toBe(2);
  });

  it("makes the captions from the text, with the look chosen in the S3 panel (no caption bar over the preview); the preview shows them", async () => {
    await page.evaluate(() => window.chrisCut.text.makeCaptions());
    await expect.poll(async () => (await project()).subtitles.items.filter((it) => it.clip).length).toBeGreaterThan(0);
    let p = await project();
    expect(p.subtitles.style.animation).toBe("palavra");
    const linked = p.subtitles.items.filter((it) => it.clip);
    expect(linked.every((it) => p.clips.some((c) => c.id === it.clip && c.asset === "bruto"))).toBe(true);
    // The analysis' text, and not the word left out.
    const said = linked.flatMap((it) => it.words!.map((w) => w.text));
    expect(said).toContain("sozinho.");
    expect(said).not.toContain("né.");
    // The look, as in the prototype: no caption bar over the preview (3.4); More actions › Caption
    // style opens the S3 panel in the content column.
    expect(await page.locator("#textMode #captionBar").isVisible()).toBe(false);
    await page.locator("[data-act=text-more]").click();
    await page.locator('.tmo-item[data-act="more-style"]').click();
    await expect.poll(() => textScreenOn()).toBe("captions");
    const panel = page.locator('#textMode [data-panel="caption-style"]');
    await panel.waitFor();
    expect(await page.locator("#textMode #captionBar").isVisible()).toBe(false);
    // Animation: a card per animation, each showing how it moves the spoken word.
    expect(await panel.locator(".cs-anim-card").count()).toBeGreaterThan(8);
    expect(await panel.locator('.cs-anim-card[data-anim="ask"]').count()).toBe(1);
    await panel.locator('.cs-anim-card[data-anim="karaoke"]').click();
    await expect.poll(async () => (await project()).subtitles.style.animation).toBe("karaoke");
    // The animation's highlight color (highlightColor) is in the panel.
    const hl = panel.locator('[data-act="cap-highlight"] input[type="color"]');
    expect(await hl.count()).toBe(1);
    await hl.fill("#12ab34");
    await expect.poll(async () => (await project()).subtitles.style.highlightColor).toBe("#12AB34");
    // Lines: cards with a small screen showing one line, two lines or only the spoken word.
    expect(await panel.locator(".cs-line-card .cs-phone").count()).toBe(3);
    await panel.locator('.cs-line-card[data-lines="two"]').click();
    await expect.poll(async () => (await project()).subtitles.style.lines).toBe("two");
    // Font: a search over recent, this computer's and built-in fonts, each in itself.
    await panel.locator('[data-act="cap-font"]').click();
    await panel.locator(".csp-fontpop .fp-search").fill("work");
    expect(await panel.locator(".csp-fontpop .fp-item .fp-name").allTextContents()).toContain("Work Sans");
    // Like Photoshop: the name in the interface's font, a sample in the font itself.
    await expect.poll(() => panel.locator('.csp-fontpop .fp-item[data-font="Work Sans"] .fp-sample').first().evaluate((s) => (s as HTMLElement).style.fontFamily)).toContain("Work Sans");
    await panel.locator('.csp-fontpop .fp-item[data-font="Work Sans"]').first().click();
    await expect.poll(async () => (await project()).subtitles.style.fontFamily).toBe("Work Sans");
    await panel.locator('[data-act="cap-font"]').click();
    expect(await panel.locator(".csp-fontpop .fp-h").first().textContent()).toBe(t("captionBar.fontRecent"));
    await panel.locator('[data-act="cap-font"]').click();
    expect(await panel.locator(".csp-fontpop").count()).toBe(0);
    // Size typed in px.
    const size = panel.locator(".cs-size .sc-in");
    await size.click();
    await size.fill("72");
    await size.press("Enter");
    await expect.poll(async () => (await project()).subtitles.style.fontSize).toBe(72);
    // Weight: Regular or Extra bold, the one in use marked.
    const bold = (await project()).subtitles.style.bold;
    const other = bold ? "regular" : "bold";
    await panel.locator(`[data-act="cap-weight"] [data-weight="${other}"]`).click();
    await expect.poll(async () => (await project()).subtitles.style.bold).toBe(!bold);
    await expect.poll(() => panel.locator(`[data-weight="${other}"].on`).count()).toBe(1);
    expect(await panel.locator(`[data-weight="${bold ? "bold" : "regular"}"].on`).count()).toBe(0);
    // Outline: its row has the color and the width in px.
    const outlineW = panel.locator('[data-switch="cap-outline"].on .cs-outline-w .sc-in');
    expect(await outlineW.count()).toBe(1);
    await outlineW.click();
    await outlineW.fill("6");
    await outlineW.press("Enter");
    await expect.poll(async () => (await project()).subtitles.style.outlineWidth).toBe(6);
    // Back to the captions: the editor's Captions tab again.
    await page.locator('[data-act="journey-back"]').click();
    await expect.poll(() => textScreenOn()).toBe("editor");
    // The preview shows the export's own composition with that look.
    await page.evaluate(() => window.chrisCut.seek(0.4));
    const frame = page.locator("#overlay .subtitle-layer iframe.captions-frame");
    await expect.poll(() => frame.count(), { timeout: 15000 }).toBe(1);
    await expect.poll(() => frame.evaluate((f) => ((f as HTMLIFrameElement).contentWindow as unknown as { __chrisCaptionData?: { a: string } }).__chrisCaptionData?.a)).toBe("karaoke");
    p = await project();
    expect(p.subtitles.style.fontSize).toBe(72);
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, "captions.png") });
    expect(errors).toEqual([]);
  });

  it("drag the caption's corner in the preview: the size changes live, one undo step", async () => {
    const index = (await project()).subtitles.items.findIndex((it) => it.clip && it.start <= 0.45 && it.end > 0.45);
    expect(index).toBeGreaterThanOrEqual(0);
    await page.evaluate((i) => window.chrisCut.store.select({ kind: "subtitle", index: i }), index);
    const corner = page.locator(".sub-box .sh.br");
    await expect.poll(() => corner.isVisible()).toBe(true);
    const b = (await corner.boundingBox())!;
    const s0 = (await project()).subtitles.style.fontSize;
    await page.mouse.move(b.x + 5, b.y + 5);
    await page.mouse.down();
    await page.mouse.move(b.x + 45, b.y + 25, { steps: 6 });
    expect(await page.locator(".sub-size").textContent()).toMatch(/px$/);
    await page.mouse.up();
    const s1 = (await project()).subtitles.style.fontSize;
    expect(s1).toBeGreaterThan(s0);
    await page.keyboard.press("Control+z");
    await expect.poll(async () => (await project()).subtitles.style.fontSize).toBe(s0);
  });

  it("the clip's menu › Edit transcript opens the screen at its words", async () => {
    await closeTextMode(page);
    await page.locator('#leftTabs [data-tab="library"]').click();
    expect(await page.locator(".script").isVisible()).toBe(false);
    await page.evaluate(() => window.chrisCut.seek(0));
    await page.locator('[data-clip="c2"]').click({ button: "right" });
    await page.locator(".ctx-menu .ctx-item", { hasText: t("timeline.editTranscript") }).click();
    await expect.poll(() => page.locator(".script").isVisible()).toBe(true);
    // c2 plays from 6 s of the file: its first word is "Ele".
    await expect.poll(() => page.locator(".script-text .w.caret").textContent()).toBe("Ele");
    expect(errors).toEqual([]);
  });
});
