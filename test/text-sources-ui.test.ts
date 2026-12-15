/**
 * Text mode's first screens in the real interface (docs/TEXT-JOURNEY.md, section 5;
 * package P8): S0 Start (the two cards, the "Automatic uses" chips, Automatic off with
 * an empty timeline), S1 Sources (a draft: checking, unchecking and dragging change
 * nothing in the project; the next button's two lines follow table 3.7; next is ONE
 * undo and sends the files without a transcript to transcription with the engine),
 * S1b Passages (a drag marks a passage; the count and the footer follow), S1c
 * Transcribing ("tidying the text" during the AI pass, a failed file with Try again
 * while the others go on, × cancels with a DELETE) and S0b Automatic (Cancel stops
 * the jobs with DELETE calls and goes back to S0).
 *
 * The transcription routes are mocked with page.route (never ElevenLabs); the job and
 * transcript events are injected through window.__ts().onEvent.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium, type Browser, type Page, type Route } from "playwright";
import { runFfmpeg } from "../src/core/ffmpeg.js";
import { folderName } from "../src/core/folder-names.js";
import { CACHE_DIR } from "../src/core/proxy.js";
import type { Transcript } from "../src/core/transcript.js";
import { t, tn } from "../src/i18n/index.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import type { JobSummary, ServerEvent } from "../src/server/types.js";
import { fakeAgent } from "./fake-agent.js";
import { freshDir, openTextMode } from "./helpers.js";

const WORDS = ["Este", "é", "o", "melhor", "trecho", "do", "arquivo", "extra", "para", "marcar"];
function transcript(assetId: string, texts: string[]): Transcript {
  return {
    assetId,
    language: "pt",
    duration: 5,
    model: "test",
    createdAt: "2026-01-01T00:00:00Z",
    words: texts.map((text, i) => ({ id: i, text, start: 0.2 + i * 0.45, end: 0.55 + i * 0.45, type: "word" as const })),
  };
}

/** The shell's automation hook (window.chrisCut.textMode), as these tests use it. */
interface SourcesHook {
  screen: string | null;
  go(screen: string, params?: Record<string, unknown>): void;
  onEvent(ev: ServerEvent): void;
  journey: { mode: string | null; sources: { assetId: string; picks?: { from: number; to: number }[] }[] | null };
}
declare global {
  interface Window {
    __ts: () => SourcesHook;
  }
}

let dir: string;
let srv: RunningServer;
let browser: Browser;
let page: Page;
const errors: string[] = [];
/** POST /api/transcripts/:id (started transcriptions) and DELETE …/job (canceled ones). */
const posts: { assetId: string; body: Record<string, unknown> }[] = [];
const deletes: string[] = [];
/** GET /api/transcribe/engines (asked before a transcription starts). */
let engineGets = 0;
/** POST /api/text-ai/passages, held until the test answers (S1b's Suggest). */
const passageReqs: Route[] = [];
/** The id of the last job the mock started, by file. */
const lastJob = new Map<string, string>();
let jobSeq = 0;

const json = (route: Route, body: unknown, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
const screen = () => page.evaluate(() => window.__ts().screen);
const go = (s: string, params?: Record<string, unknown>) => page.evaluate(([s, params]) => window.__ts().go(s, params), [s, params] as const);
const project = () => page.evaluate(() => JSON.stringify(window.chrisCut.store.project));
const undoDepth = () => page.evaluate(() => (window.chrisCut.store as unknown as { past: unknown[] }).past.length);
const nextWhat = () => page.locator("[data-act=journey-next] .tm-next-what").textContent();
const nextStep = () => page.locator("[data-act=journey-next] .tm-next-step").textContent();
const rowOrder = () => page.locator(".tsa-sources .tsa-row").evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.asset));
const checkedOrder = () => page.locator(".tsa-sources .tsa-row.on").evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.asset));
const row = (id: string) => page.locator(`.tsa-sources .tsa-row[data-asset="${id}"]`);
const trnRow = (id: string) => page.locator(`.tsa-trn-row[data-asset="${id}"]`);
const event = (ev: ServerEvent) => page.evaluate((ev) => window.__ts().onEvent(ev), ev);
const jobEvent = (assetId: string, o: Partial<JobSummary>) =>
  event({ type: "job", job: { id: lastJob.get(assetId)!, type: "transcribe", label: assetId, status: "running", progress: 0, createdAt: Date.now() - 2000, assetId, ...o } });

beforeAll(async () => {
  dir = await freshDir("text-sources-ui");
  const media = path.join(dir, "media");
  await mkdir(media, { recursive: true });
  // Three files with speech (two on the timeline, one only in the library) and one without audio.
  for (const [name, color, d] of [["fala", "0x336699", 6], ["outra", "0x993366", 4], ["extra", "0x669933", 5]] as const) {
    await runFfmpeg([
      "-f", "lavfi", "-i", `color=c=${color}:s=180x320:r=30:d=${d}`,
      "-f", "lavfi", "-i", `sine=f=330:d=${d}:sample_rate=48000`,
      "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest",
      path.join(media, `${name}.mp4`),
    ]);
  }
  await runFfmpeg(["-f", "lavfi", "-i", "color=c=0x999999:s=180x320:r=30:d=3", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-an", path.join(media, "mudo.mp4")]);
  // Only the library file has a transcript (nothing on the timeline is transcribed: Text mode opens on Start).
  const cache = path.join(dir, CACHE_DIR, folderName("transcripts"));
  await mkdir(cache, { recursive: true });
  await writeFile(path.join(cache, "extra.json"), JSON.stringify({ transcript: transcript("extra", WORDS), analysis: null }));
  const file = path.join(dir, "Fontes.chris");
  await writeFile(
    file,
    JSON.stringify({
      format: { aspect: "9:16", width: 180, height: 320, fps: 30 },
      assets: [
        { id: "fala", type: "video", path: "media/fala.mp4" },
        { id: "outra", type: "video", path: "media/outra.mp4" },
        { id: "extra", type: "video", path: "media/extra.mp4" },
        { id: "mudo", type: "video", path: "media/mudo.mp4" },
      ],
      tracks: [{ id: "v1" }],
      clips: [
        { id: "c1", asset: "fala", track: "v1", start: 0, in: 0, out: 6 },
        { id: "c2", asset: "outra", track: "v1", start: 6, in: 0, out: 4 },
      ],
    }),
  );
  const agent = fakeAgent();
  srv = await startServer({ projectFile: file, port: 0, log: false, renderHyperframes: false, encoderProbe: async () => false, agentQuery: agent.query, agentAuthStatus: async () => ({ loggedIn: true, authMethod: "claude.ai" }) });
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1360, height: 900 } });
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(() => {
    localStorage.setItem("chrisCut.chatOpen", "0");
    window.__ts = () => (window.chrisCut as unknown as { textMode: SourcesHook }).textMode;
  });
  await page.route("**/api/transcribe/engines", (route) => {
    engineGets++;
    return json(route, { elevenlabs: true, local: false, default: "elevenlabs", localModel: false, localBinary: false });
  });
  await page.route("**/api/text-ai/**", (route) => {
    const req = route.request();
    if (req.method() === "POST" && req.url().endsWith("/api/text-ai/passages")) {
      passageReqs.push(route);
      return;
    }
    if (req.method() === "DELETE") return json(route, { canceled: 1 });
    return route.fallback();
  });
  await page.route("**/api/transcripts/**", async (route) => {
    const req = route.request();
    const parts = new URL(req.url()).pathname.split("/").slice(3); // after /api/transcripts
    const id = decodeURIComponent(parts[0] ?? "");
    if (req.method() === "POST" && parts.length === 1) {
      posts.push({ assetId: id, body: (req.postDataJSON() ?? {}) as Record<string, unknown> });
      const job: JobSummary = { id: `j-${id}-${++jobSeq}`, type: "transcribe", label: id, status: "running", progress: 0.02, createdAt: Date.now(), assetId: id };
      lastJob.set(id, job.id);
      return json(route, job);
    }
    if (req.method() === "DELETE" && parts[1] === "job") {
      deletes.push(id);
      return json(route, { canceled: true });
    }
    return route.fallback();
  });
  await page.goto(srv.url);
  await page.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 90_000 });
  await page.waitForFunction(() => {
    const m = (window.chrisCut.store as unknown as { media?: Record<string, { duration?: number }> }).media ?? {};
    return ["fala", "outra", "extra", "mudo"].every((id) => (m[id]?.duration ?? 0) > 0);
  });
});

afterAll(async () => {
  await browser?.close();
  await srv?.close();
});

describe("Text mode: Start, Sources, Passages, Transcribing, Automatic", () => {
  let original = "";
  let depth = 0;

  it("S0: entering with nothing on the timeline transcribed opens Start, Automatic on by default, the four 'uses' chips", async () => {
    await openTextMode(page);
    await expect.poll(screen).toBe("start");
    expect(await page.locator(".tsa-start-head h1").textContent()).toBe(t("textStart.title"));
    const auto = page.locator("[data-act=start-auto]");
    const steps = page.locator("[data-act=start-steps]");
    expect(await auto.isEnabled()).toBe(true);
    expect(await auto.getAttribute("aria-pressed")).toBe("true");
    expect(await steps.getAttribute("aria-pressed")).toBe("false");
    expect(await auto.locator(".tsa-card-title").textContent()).toBe(t("textStart.auto"));
    expect(await steps.locator(".tsa-card-title").textContent()).toBe(t("textStart.steps"));
    for (const act of ["start-use-sources", "start-use-cuts", "start-use-zoom", "start-use-captions"]) expect(await page.locator(`[data-act=${act}]`).count(), act).toBe(1);
    // No step bar's footer on Start: the cards are the choice.
    expect(await page.locator(".tm-foot").isVisible()).toBe(false);
    expect(errors).toEqual([]);
  });

  it("S1: the draft (check, uncheck, drag) changes nothing in the project; the next button's two lines follow table 3.7", async () => {
    original = await project();
    depth = await undoDepth();
    await page.locator("[data-act=start-steps]").click();
    await expect.poll(screen).toBe("sources");
    expect(await page.locator(".tsa-sources h1").textContent()).toBe(t("textStart.srcTitle"));
    // The speech on the timeline first (checked, in its order), then the library.
    expect(await checkedOrder()).toEqual(["fala", "outra"]);
    expect((await rowOrder()).slice(0, 2)).toEqual(["fala", "outra"]);
    expect(new Set(await rowOrder())).toEqual(new Set(["fala", "outra", "extra", "mudo"]));
    // A file without audio cannot be checked; its reason is a tooltip.
    expect(await row("mudo").locator("[data-act=src-check]").isDisabled()).toBe(true);
    expect(await row("mudo").locator(".tsa-file").getAttribute("data-tip")).toBe(t("textStart.noAudioTip"));
    expect(await row("mudo").locator(".tsa-state").textContent()).toBe(t("textStart.stNoAudio"));
    expect(await row("fala").locator(".tsa-state").textContent()).toBe(t("textStart.stOn"));
    // Two files to transcribe: 6 s + 4 s.
    expect(await nextStep()).toBe(t("textStart.nextTranscription"));
    expect(await nextWhat()).toBe(`${t("textShell.nextStep")} · ${tn("textStart.transcribesN", 2, { time: "0:10" })}`);

    await row("outra").locator("[data-act=src-check]").uncheck();
    expect(await checkedOrder()).toEqual(["fala"]);
    expect(await nextWhat()).toBe(`${t("textShell.nextStep")} · ${tn("textStart.transcribesN", 1, { time: "0:06" })}`);
    // A transcribed file from the library: it joins the edit, nothing more to transcribe for it.
    await row("extra").locator("[data-act=src-check]").check();
    expect(await checkedOrder()).toEqual(["fala", "extra"]);
    expect(await row("extra").locator(".tsa-state").textContent()).toBe(t("textStart.stNew"));
    expect(await nextWhat()).toBe(`${t("textShell.nextStep")} · ${tn("textStart.transcribesN", 1, { time: "0:06" })}`);
    // Only transcribed files: nothing to transcribe, the next step is Cuts.
    await row("fala").locator("[data-act=src-check]").uncheck();
    expect(await checkedOrder()).toEqual(["extra"]);
    expect(await nextStep()).toBe(t("textStart.nextCuts"));
    expect(await nextWhat()).toBe(`${t("textShell.nextStep")} · ${t("textStart.nothingToTranscribe")}`);
    // Nothing checked: next is off, with its reason as a tooltip.
    await row("extra").locator("[data-act=src-check]").uncheck();
    expect(await checkedOrder()).toEqual([]);
    expect(await page.locator("[data-act=journey-next]").isDisabled()).toBe(true);
    expect(await page.locator("[data-act=journey-next]").getAttribute("data-tip")).toBe(t("textStart.checkOne"));

    // Checked again (each goes to the end of the edit), then outra dragged above fala.
    await row("fala").locator("[data-act=src-check]").check();
    await row("outra").locator("[data-act=src-check]").check();
    expect(await checkedOrder()).toEqual(["fala", "outra"]);
    const handle = (await row("outra").locator("[data-act=src-drag]").boundingBox())!;
    const target = (await row("fala").boundingBox())!;
    await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
    await page.mouse.down();
    await page.mouse.move(handle.x + handle.width / 2, target.y + 6, { steps: 6 });
    expect(await page.locator(".tsa-sources .drop-before").count()).toBe(1);
    await page.mouse.up();
    expect(await checkedOrder()).toEqual(["outra", "fala"]);
    expect(await row("outra").locator(".tsa-num").textContent()).toBe("1");
    // The keyboard does the same (Alt+↓ / Alt+↑ on the handle).
    await row("outra").locator("[data-act=src-drag]").focus();
    await page.keyboard.press("Alt+ArrowDown");
    expect(await checkedOrder()).toEqual(["fala", "outra"]);
    await row("outra").locator("[data-act=src-drag]").focus();
    await page.keyboard.press("Alt+ArrowUp");
    expect(await checkedOrder()).toEqual(["outra", "fala"]);

    // Nothing reached the project: the same JSON, no undo step.
    expect(await project()).toBe(original);
    expect(await undoDepth()).toBe(depth);
    expect(posts).toEqual([]);
    expect(errors).toEqual([]);
  });

  it("S1b: a drag over the text marks a passage; the count and the footer follow; 'Use the whole file' clears them; the project is untouched", async () => {
    await row("extra").locator("[data-act=src-check]").check();
    await row("extra").locator("[data-act=src-passages]").click();
    await expect.poll(screen).toBe("passages");
    const words = page.locator(".tsa-pas-text .sv-w:not(.sv-pause)");
    await expect.poll(() => words.count()).toBe(WORDS.length);
    expect(await page.locator(".tsa-pas-count").isVisible()).toBe(false);
    expect(await nextWhat()).toBe(`${t("textShell.nextStep")} · ${t("textStart.usesWhole")}`);
    expect(await nextStep()).toBe(t("textStart.nextSources"));
    // Drag from the 4th word to the 6th.
    const a = (await words.nth(3).boundingBox())!;
    const b = (await words.nth(5).boundingBox())!;
    await page.mouse.move(a.x + 2, a.y + a.height / 2);
    await page.mouse.down();
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 6 });
    await page.mouse.up();
    // "1 passage marked": the count only, no total length (9.3 X4).
    await expect.poll(() => page.locator(".tsa-pas-count").textContent()).toBe(tn("textStart.marked", 1));
    expect(await nextWhat()).toBe(`${t("textShell.nextStep")} · ${tn("textStart.usesOnly", 1)}`);
    // The draft row holds the passage (padded around its words), shown back in Sources.
    const picks = await page.evaluate(() => window.__ts().journey.sources?.find((r) => r.assetId === "extra")?.picks);
    expect(picks).toHaveLength(1);
    expect(picks![0].from).toBeLessThanOrEqual(0.2 + 3 * 0.45);
    expect(picks![0].to).toBeGreaterThanOrEqual(0.55 + 5 * 0.45);
    await page.locator("[data-act=journey-next]").click();
    await expect.poll(screen).toBe("sources");
    expect(await row("extra").locator(".tsa-picks").textContent()).toBe(` · ${tn("textStart.passagesN", 1)}`);
    // Back in Passages, "Use the whole file" clears them.
    await row("extra").locator("[data-act=src-passages]").click();
    await expect.poll(screen).toBe("passages");
    await page.locator("[data-act=journey-secondary]").click();
    await expect.poll(screen).toBe("sources");
    expect(await row("extra").locator(".tsa-picks").count()).toBe(0);
    await row("extra").locator("[data-act=src-check]").uncheck();
    expect(await checkedOrder()).toEqual(["outra", "fala"]);
    expect(await project()).toBe(original);
    expect(await undoDepth()).toBe(depth);
    expect(errors).toEqual([]);
  });

  it("S1's next applies the draft as ONE undo and sends the untranscribed files to transcription with the engine", async () => {
    await page.locator("[data-act=journey-next]").click();
    await expect.poll(screen).toBe("transcribing");
    expect(await undoDepth()).toBe(depth + 1);
    // The new order: outra first.
    const clips = await page.evaluate(() => window.chrisCut.store.project.clips.map((c) => [c.asset, c.start]));
    expect(clips.find(([a]) => a === "outra")![1]).toBe(0);
    expect(clips.find(([a]) => a === "fala")![1]).toBeGreaterThan(0);
    await expect.poll(() => posts.length).toBe(2);
    expect(posts.map((p) => p.assetId).sort()).toEqual(["fala", "outra"]);
    for (const p of posts) expect(p.body.engine).toBe("elevenlabs");
    // One undo brings the timeline back exactly.
    await page.evaluate(() => window.chrisCut.store.undo());
    await expect.poll(project).toBe(original);
    expect(await undoDepth()).toBe(depth);
    expect(errors).toEqual([]);
  });

  it("S1c: 'tidying the text' during the AI pass; a failed file shows Try again while the other goes on; × cancels with a DELETE", async () => {
    await expect.poll(() => page.locator(".tsa-trn-row").count()).toBe(2);
    await jobEvent("outra", { progress: 0.3 });
    await expect.poll(() => trnRow("outra").getAttribute("data-state")).toBe("running");
    expect(await trnRow("outra").locator("[data-act=trn-cancel]").count()).toBe(1);
    // The transcription itself is done at 60%: the same job then tidies the text.
    await jobEvent("outra", { progress: 0.75 });
    await expect.poll(() => trnRow("outra").getAttribute("data-state")).toBe("tidying");
    expect(await trnRow("outra").locator(".tsa-trn-state").textContent()).toBe(t("textStart.tidying"));
    // fala fails: red with its reason and Try again; outra goes on.
    await jobEvent("fala", { status: "error", error: "All the keys are out of credit." });
    await expect.poll(() => trnRow("fala").getAttribute("data-state")).toBe("failed");
    expect(await trnRow("fala").locator(".tsa-trn-state").textContent()).toBe("All the keys are out of credit.");
    expect(await trnRow("fala").locator("[data-act=trn-retry]").textContent()).toBe(t("textStart.retry"));
    expect(await trnRow("outra").getAttribute("data-state")).toBe("tidying");
    // While a file still works, the next button says you can go on.
    expect(await nextStep()).toBe(t("textStart.nextCuts"));
    expect(await nextWhat()).toBe(`${t("textShell.nextStep")} · ${t("textStart.goOn")}`);
    // Try again starts that file again (with the engine).
    await trnRow("fala").locator("[data-act=trn-retry]").click();
    await expect.poll(() => posts.length).toBe(3);
    expect(posts[2]).toEqual({ assetId: "fala", body: { engine: "elevenlabs" } });
    await expect.poll(() => trnRow("fala").getAttribute("data-state")).not.toBe("failed");
    // × on fala: a DELETE; its row stays, cancelled, with Try again (it stays untranscribed: the tooltip says so).
    await trnRow("fala").locator("[data-act=trn-cancel]").click();
    await expect.poll(() => deletes).toEqual(["fala"]);
    await expect.poll(() => trnRow("fala").getAttribute("data-state")).toBe("canceled");
    expect(await trnRow("fala").locator(".tsa-trn-state").textContent()).toBe(t("textStart.trnCanceled"));
    expect(await trnRow("fala").getAttribute("data-tip")).toBe(t("textStart.trnCanceledTip"));
    expect(await trnRow("fala").locator("[data-act=trn-retry]").count()).toBe(1);
    expect(await trnRow("fala").locator("[data-act=trn-cancel]").count()).toBe(0);
    expect(await trnRow("outra").count()).toBe(1);
    expect(errors).toEqual([]);
  });

  it("S0b: Automatic shows its three stages; Cancel stops every running job (DELETE) and goes back to Start", async () => {
    deletes.length = 0;
    await go("start");
    await expect.poll(screen).toBe("start");
    await page.locator("[data-act=start-auto]").click();
    await expect.poll(screen).toBe("auto");
    expect(await page.locator(".tsa-auto h1").textContent()).toBe(t("textStart.autoTitle"));
    expect(await page.locator(".tsa-stages .tsa-stage-title").allTextContents()).toEqual([t("textStart.stageTranscribe"), t("textStart.stageFind"), t("textStart.stageCaptions")]);
    // outra was still running (left alone); fala was canceled: it starts again (its third start: S1's next, Try again, now).
    await expect.poll(() => posts.filter((p) => p.assetId === "fala").length).toBe(3);
    expect(posts[posts.length - 1]).toEqual({ assetId: "fala", body: { engine: "elevenlabs" } });
    expect(posts.filter((p) => p.assetId === "outra").length).toBe(1);
    // The next button opens the review by itself.
    expect(await page.locator("[data-act=journey-next]").isDisabled()).toBe(true);
    expect(await nextWhat()).toBe(t("textShell.opensByItself"));
    await page.locator("[data-act=journey-back]").click();
    await expect.poll(screen).toBe("start");
    expect([...deletes].sort()).toEqual(["fala", "outra"]);
    expect(await page.evaluate(() => window.__ts().journey.mode)).toBe(null);
    // Nothing was applied.
    expect(await project()).toBe(original);
    expect(errors).toEqual([]);
  });

  it("S0: with no speech on the timeline, Automatic is off (with its reason) and Step by step is the default", async () => {
    await page.evaluate(() => {
      const s = window.chrisCut.store;
      s.apply({ ...s.project, clips: [] });
    });
    await go("start");
    await expect.poll(() => page.locator("[data-act=start-auto]").isDisabled()).toBe(true);
    expect(await page.locator(".tsa-card-wrap").getAttribute("data-tip")).toBe(t("textStart.autoOff"));
    expect(await page.locator("[data-act=start-steps]").getAttribute("aria-pressed")).toBe("true");
    await page.evaluate(() => window.chrisCut.store.undo());
    await expect.poll(project).toBe(original);
    await go("start");
    await expect.poll(() => page.locator("[data-act=start-auto]").isEnabled()).toBe(true);
    expect(errors).toEqual([]);
  });
});

describe("Automatic's files, Try again's engine, a steady list and the steps opened alone (P13c)", () => {
  let original = "";
  const steps = () => page.locator(".tm-steps").count();
  const backLabel = () => page.locator("[data-act=journey-back]").textContent();

  beforeAll(async () => {
    original = await project();
    await runFfmpeg(["-f", "lavfi", "-i", "sine=f=220:d=4:sample_rate=48000", "-c:a", "pcm_s16le", path.join(dir, "media", "musica.wav")]);
  });

  it("S0: a timeline with only an untranscribed music file has nothing for Automatic (W1): the card is off", async () => {
    await page.evaluate(() => {
      const s = window.chrisCut.store;
      const p = structuredClone(s.project);
      p.assets.push({ id: "musica", type: "audio", path: "media/musica.wav" } as (typeof p.assets)[number]);
      p.clips = [{ id: "m1", asset: "musica", track: "v1", start: 0, in: 0, out: 4 } as (typeof p.clips)[number]];
      s.apply(p);
    });
    await page.waitForFunction(() => {
      const m = (window.chrisCut.store as unknown as { media?: Record<string, { duration?: number }> }).media ?? {};
      return (m.musica?.duration ?? 0) > 0;
    }, null, { timeout: 30_000 });
    await go("start");
    await expect.poll(screen).toBe("start");
    await expect.poll(() => page.locator("[data-act=start-auto]").isDisabled()).toBe(true);
    expect(await page.locator("[data-act=start-steps]").getAttribute("aria-pressed")).toBe("true");
    await page.evaluate(() => window.chrisCut.store.undo());
    await expect.poll(project).toBe(original);
    await go("start");
    await expect.poll(() => page.locator("[data-act=start-auto]").isEnabled()).toBe(true);
  });

  it("S0b: Try again on a failed file transcribes it again with the remembered engine (X5)", async () => {
    await go("start");
    await expect.poll(screen).toBe("start");
    const before = posts.length;
    await page.locator("[data-act=start-auto]").click();
    await expect.poll(screen).toBe("auto");
    await expect.poll(() => posts.length).toBe(before + 2);
    await jobEvent("fala", { status: "error", error: "All the keys are out of credit." });
    const retry = page.locator(".tsa-auto [data-act=busy-retry]");
    await retry.waitFor();
    await retry.click();
    await expect.poll(() => posts.length).toBe(before + 3);
    expect(posts[posts.length - 1]).toEqual({ assetId: "fala", body: { engine: "elevenlabs" } });
    deletes.length = 0;
    await page.locator("[data-act=journey-back]").click();
    await expect.poll(screen).toBe("start");
    expect(await project()).toBe(original);
  });

  it("S1: a media update does not redraw the rows: the focus stays and Alt+arrows go on working", async () => {
    await go("sources");
    await expect.poll(screen).toBe("sources");
    await row("outra").locator("[data-act=src-drag]").focus();
    const order = await checkedOrder();
    const same = await page.evaluate(() => {
      const el = document.activeElement;
      (window.chrisCut.store as unknown as { emit(r: string): void }).emit("media");
      return document.activeElement === el && document.body.contains(el);
    });
    expect(same).toBe(true);
    await page.keyboard.press(order[0] === "outra" ? "Alt+ArrowDown" : "Alt+ArrowUp");
    expect(await checkedOrder()).toEqual([...order].reverse());
    expect(await project()).toBe(original);
  });

  it("S1 alone (More actions): a fresh draft, no step bar, “Back to the text”; with nothing to transcribe next applies in one undo and opens the editor", async () => {
    const depth = await undoDepth();
    await go("sources", { alone: true });
    await expect.poll(screen).toBe("sources");
    // The draft of the timeline, not the one left by the journey.
    await expect.poll(checkedOrder).toEqual(["fala", "outra"]);
    expect(await steps()).toBe(0);
    expect(await backLabel()).toBe(t("textMore.back"));
    expect(await nextStep()).toBe(t("textStart.nextTranscription"));
    await row("fala").locator("[data-act=src-check]").uncheck();
    await row("outra").locator("[data-act=src-check]").uncheck();
    await row("extra").locator("[data-act=src-check]").check();
    expect(await nextStep()).toBe(t("textStart.nextEditor"));
    await page.locator("[data-act=journey-next]").click();
    await expect.poll(screen).toBe("editor");
    expect(await undoDepth()).toBe(depth + 1);
    const assets = await page.evaluate(() => window.chrisCut.store.project.clips.map((c) => c.asset));
    expect(assets).toContain("extra");
    await page.evaluate(() => window.chrisCut.store.undo());
    await expect.poll(project).toBe(original);
    // Back to the text leaves without applying anything.
    await go("sources", { alone: true });
    await expect.poll(screen).toBe("sources");
    await row("fala").locator("[data-act=src-check]").uncheck();
    await page.locator("[data-act=journey-back]").click();
    await expect.poll(screen).toBe("editor");
    expect(await project()).toBe(original);
  });

  it("S1c alone: no step bar, “Back to the text”, and next is the editor", async () => {
    await go("transcribing", { alone: true, assetIds: ["fala"] });
    await expect.poll(screen).toBe("transcribing");
    expect(await steps()).toBe(0);
    expect(await backLabel()).toBe(t("textMore.back"));
    expect(await nextStep()).toBe(t("textStart.nextEditor"));
    await page.locator("[data-act=journey-next]").click();
    await expect.poll(screen).toBe("editor");
    expect(await project()).toBe(original);
    expect(errors).toEqual([]);
  });
});

describe("A new file in Passages, the busy Suggest button, Automatic's speech and a bed transcribed meanwhile (final review)", () => {
  let original = "";
  const cache = () => path.join(dir, CACHE_DIR, folderName("transcripts"));
  const waitMedia = (id: string) =>
    page.waitForFunction((id) => ((window.chrisCut.store as unknown as { media?: Record<string, { duration?: number }> }).media?.[id]?.duration ?? 0) > 0, id, { timeout: 30_000 });
  /** The timeline: `clips`, with the music bed in the library. */
  const withBed = (clips: { id: string; asset: string; start: number; out: number }[]) =>
    page.evaluate((clips) => {
      const s = window.chrisCut.store;
      const p = structuredClone(s.project);
      if (!p.assets.some((a) => a.id === "musica")) p.assets.push({ id: "musica", type: "audio", path: "media/musica.wav" } as (typeof p.assets)[number]);
      p.clips = clips.map((c) => ({ ...c, track: "v1", in: 0 }) as (typeof p.clips)[number]);
      s.apply(p);
    }, clips);

  beforeAll(async () => {
    original = await project();
    await go("sources");
    await page.waitForFunction(() => window.__ts().screen === "sources");
  });

  it("S1b on a file with no transcript and no job transcribes it right there: engines, one POST, the busy card, then its text", async () => {
    await runFfmpeg([
      "-f", "lavfi", "-i", "color=c=0x445566:s=180x320:r=30:d=5",
      "-f", "lavfi", "-i", "sine=f=440:d=5:sample_rate=48000",
      "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest",
      path.join(dir, "media", "nova.mp4"),
    ]);
    await page.evaluate(() => {
      const s = window.chrisCut.store;
      const p = structuredClone(s.project);
      p.assets.push({ id: "nova", type: "video", path: "media/nova.mp4" } as (typeof p.assets)[number]);
      s.apply(p);
    });
    await waitMedia("nova");
    const gets = engineGets;
    await go("passages", { assetId: "nova" });
    await expect.poll(screen).toBe("passages");
    // Not a job of the file running: it is transcribed now, with the engine.
    await expect.poll(() => posts.filter((p) => p.assetId === "nova").length).toBe(1);
    expect(engineGets).toBeGreaterThan(gets);
    expect(posts.find((p) => p.assetId === "nova")!.body.engine).toBe("elevenlabs");
    const card = page.locator(".tsa-pas-text .ab-card");
    await expect.poll(() => card.locator(".ab-card-title").textContent()).toBe(t("textStart.transcribingFile", { name: "nova.mp4" }));
    await jobEvent("nova", { progress: 0.3 });
    // The transcript arrives: the text takes the card's place.
    await writeFile(path.join(cache(), "nova.json"), JSON.stringify({ transcript: transcript("nova", WORDS), analysis: null }));
    await jobEvent("nova", { status: "done", progress: 1 });
    await event({ type: "transcript", assetId: "nova" });
    await expect.poll(() => page.locator(".tsa-pas-text .sv-w:not(.sv-pause)").count(), { timeout: 10_000 }).toBe(WORDS.length);
    expect(await card.count()).toBe(0);
    expect(posts.filter((p) => p.assetId === "nova").length).toBe(1);
    await go("sources");
    await expect.poll(screen).toBe("sources");
    await page.evaluate(() => window.chrisCut.store.undo());
    await expect.poll(project).toBe(original);
    expect(errors).toEqual([]);
  });

  it("S1b: the find field opens with its button; while Suggest works the button is its busy pill alone", async () => {
    await go("passages", { assetId: "extra" });
    await expect.poll(screen).toBe("passages");
    await expect.poll(() => page.locator(".tsa-pas-text .sv-w:not(.sv-pause)").count()).toBe(WORDS.length);
    expect(await page.locator(".tsa-find-row").isVisible()).toBe(false);
    await page.locator("[data-act=pas-find]").click();
    expect(await page.locator(".tsa-find-row").isVisible()).toBe(true);
    await page.locator("[data-act=pas-suggest]").click();
    await expect.poll(() => passageReqs.length).toBe(1);
    // Pattern 1: the button itself became the pill (nothing left to click a second time).
    expect(await page.locator("[data-act=pas-suggest]").isVisible()).toBe(false);
    expect(await page.locator(".tsa-pas .ab-bbtn.busy").isVisible()).toBe(true);
    const body = passageReqs[0].request().postDataJSON() as { job: string };
    await json(passageReqs[0], { job: body.job, ranges: [{ from: 3, to: 5, why: "best" }] });
    await expect.poll(() => page.locator(".tsa-pas-count").textContent()).toBe(tn("textStart.marked", 1));
    await page.locator("[data-act=pas-clear]").click();
    await go("sources");
    await expect.poll(screen).toBe("sources");
    expect(await project()).toBe(original);
    expect(errors).toEqual([]);
  });

  it("S0b: Automatic's speech counts its own files only, not an untranscribed music bed (W1)", async () => {
    await withBed([
      { id: "c1", asset: "fala", start: 0, out: 6 },
      { id: "m1", asset: "musica", start: 6, out: 4 },
    ]);
    await waitMedia("musica");
    await go("start");
    await expect.poll(screen).toBe("start");
    await page.locator("[data-act=start-auto]").click();
    await expect.poll(screen).toBe("auto");
    expect(await page.locator('.tsa-stage[data-stage="1"] .tsa-stage-detail').textContent()).toBe(tn("textStart.files", 1, { speech: "0:06" }));
    await page.locator("[data-act=journey-back]").click();
    await expect.poll(screen).toBe("start");
    await page.evaluate(() => window.chrisCut.store.undo());
    await expect.poll(project).toBe(original);
    expect(errors).toEqual([]);
  });

  it("S1: a music bed transcribed while the draft is kept is still never removed: next changes nothing (W1)", async () => {
    await withBed([
      { id: "e1", asset: "extra", start: 0, out: 5 },
      { id: "m1", asset: "musica", start: 5, out: 4 },
    ]);
    await waitMedia("musica");
    const withIt = await project();
    const depth = await undoDepth();
    await page.evaluate(() => (window.__ts().journey.sources = null));
    await go("sources");
    await expect.poll(screen).toBe("sources");
    await expect.poll(checkedOrder).toEqual(["extra"]);
    expect(await row("musica").locator("[data-act=src-check]").isChecked()).toBe(false);
    // Transcribed elsewhere (Timeline mode, the assistant) while the draft is kept.
    await writeFile(path.join(cache(), "musica.json"), JSON.stringify({ transcript: transcript("musica", WORDS), analysis: null }));
    await event({ type: "transcript", assetId: "musica" });
    await expect.poll(() => row("musica").locator(".tsa-state").textContent(), { timeout: 10_000 }).toBe(t("textStart.stOnTranscribed"));
    expect(await checkedOrder()).toEqual(["extra"]);
    await page.locator("[data-act=journey-next]").click();
    await expect.poll(screen).toBe("cuts");
    expect(await project()).toBe(withIt);
    expect(await undoDepth()).toBe(depth);
    await page.evaluate(() => window.chrisCut.store.undo());
    await expect.poll(project).toBe(original);
    expect(errors).toEqual([]);
  });
});
