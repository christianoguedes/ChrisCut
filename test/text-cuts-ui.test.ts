/**
 * Text mode, step 2 in the real interface (docs/TEXT-JOURNEY.md, S2, S2b) and the
 * review of its cuts, which lives in the Text step (step 3, the editor's Cut tab):
 * S2 always opens on Manual, savings and the "suggested" badge only once the AI pass
 * is ready, the text with the cuts marked straight away when nothing has to be asked,
 * S2b for instructions and Summary (the right routes), its counts growing with `partial`
 * events, Cancel and "go on without waiting"; the Text step's cuts panel: switches,
 * Pauses field (D1), the popover of one cut, ◀ ▶, "Listen without it", the one-undo next
 * (to Captions, step 4), "Dismiss all", and the P0 case (the first sentence of a clip
 * at 0 with captions).
 *
 * The transcripts are real files in the project's cache; the AI routes (analyze,
 * job cancel, summary) and the job list are mocked with page.route: nothing here
 * calls Claude, ElevenLabs or whisper.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium, type Browser, type Page, type Route } from "playwright";
import { runFfmpeg } from "../src/core/ffmpeg.js";
import { folderName } from "../src/core/folder-names.js";
import { CACHE_DIR } from "../src/core/proxy.js";
import type { CutSuggestion, TranscriptBundle } from "../src/core/transcript.js";
import type { JourneyState } from "../src/core/text-journey.js";
import type { ScriptDoc } from "../src/core/script.js";
import { fmtNumber, t, tn } from "../src/i18n/index.js";
import { parseProject, type Project } from "../src/schema/project.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import type { JobSummary, ServerEvent } from "../src/server/types.js";
import { icon } from "../web/src/ui/icons.js";
import { fakeAgent } from "./fake-agent.js";
import { freshDir, openTextMode, textNext, textNextStep, textNextWhat } from "./helpers.js";

/** The shell, as these tests use it (window.chrisCut.textMode). */
interface TextModeHook {
  isOpen: boolean;
  screen: string | null;
  journey: JourneyState;
  go(screen: string, params?: Record<string, unknown>): void;
  doc(): ScriptDoc;
  onEvent(e: ServerEvent): void;
  register(m: { id: string; mount(host: HTMLElement): () => void }): void;
}
declare global {
  interface Window {
    __tc: () => TextModeHook;
    __sawFinding: boolean;
    __times: number[];
    __sampling: boolean;
  }
}

const w = (id: number, text: string, start: number, end: number, type: "word" | "event" = "word") => ({ id, text, start, end, type });
const cut = (id: string, reason: CutSuggestion["reason"], from: number, to: number, words: { start: number; end: number }[], note: string, enabled = true): CutSuggestion => ({
  id,
  reason,
  from,
  to,
  start: words[from].start,
  end: words[to].end,
  note,
  enabled,
});

const FALA_WORDS = [
  w(0, "Olá", 0.3, 0.6),
  w(1, "pessoal.", 0.65, 1.1),
  w(2, "é...", 1.3, 1.6),
  w(3, "hoje", 1.8, 2.0),
  w(4, "vamos", 2.05, 2.3),
  w(5, "falar", 2.35, 2.6),
  w(6, "hoje", 2.9, 3.1),
  w(7, "vamos", 3.15, 3.4),
  w(8, "falar", 3.45, 3.7),
  w(9, "de", 3.75, 3.85),
  w(10, "edição.", 3.9, 4.4),
  // a 3.1 s pause
  w(11, "É", 7.5, 7.6),
  w(12, "muito", 7.65, 7.9),
  w(13, "fácil.", 7.95, 8.4),
  w(14, "(risos)", 8.6, 9.2, "event"),
  w(15, "Tchau.", 9.5, 9.9),
];
const OUTRA_WORDS = [w(0, "Segunda", 0.5, 0.9), w(1, "parte", 0.95, 1.3), w(2, "do", 1.35, 1.45), w(3, "vídeo.", 1.5, 2.0), w(4, "Ahn", 2.3, 2.6), w(5, "aqui", 2.8, 3.1), w(6, "termina.", 3.15, 3.7)];

const transcript = (assetId: string, words: ReturnType<typeof w>[]) => ({ assetId, language: "pt", duration: 12, model: "test", createdAt: "2026-12-01T10:00:00.000Z", words });
const FALA: TranscriptBundle = {
  transcript: transcript("fala", FALA_WORDS),
  analysis: {
    display: {},
    cuts: [
      cut("c0", "erro", 0, 1, FALA_WORDS, "false start"),
      cut("c1", "hesitacao", 2, 2, FALA_WORDS, "filler"),
      cut("c2", "repeticao", 3, 5, FALA_WORDS, "said twice; the second take stays"),
      cut("c3", "som", 14, 14, FALA_WORDS, "laugh"),
      cut("c4", "fora", 15, 15, FALA_WORDS, "goodbye", false),
    ],
    createdAt: "2026-12-01T10:01:00.000Z",
  },
};
const OUTRA: TranscriptBundle = {
  transcript: transcript("outra", OUTRA_WORDS),
  analysis: { display: {}, cuts: [cut("a1", "hesitacao", 4, 4, OUTRA_WORDS, "filler")], createdAt: "2026-12-01T10:01:00.000Z" },
};

let dir: string;
let srv: RunningServer;
let browser: Browser;
let page: Page;
const errors: string[] = [];
/** Set to a folder to save screenshots of the three screens. */
const shotDir = process.env.TEXT_SHOTS;
const shot = async (name: string) => {
  if (shotDir) await page.screenshot({ path: path.join(shotDir, `${name}.png`) });
};

/** The mocked server parts. */
const mock = {
  jobs: [] as JobSummary[],
  bundles: new Map<string, TranscriptBundle>(),
  analyze: [] as { assetId: string; body: { instructions?: string } }[],
  /** POST /api/transcripts/:id of a file whose bundle is mocked (an AI pass run again). */
  starts: [] as string[],
  cancels: [] as string[],
  summary: [] as { targetSeconds: number; instructions?: string; job?: string }[],
  summaryRoute: null as Route | null,
};
const json = (route: Route, body: unknown, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
const runningJob = (assetId: string, progress = 0.7): JobSummary => ({ id: `job-${assetId}`, type: "transcribe", label: assetId, status: "running", progress, createdAt: Date.now(), assetId });

async function mockRoutes(p: Page): Promise<void> {
  await p.route("**/api/jobs", async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const real = (await (await route.fetch({ maxRetries: 2 })).json()) as JobSummary[];
    return json(route, [...real, ...mock.jobs]);
  });
  await p.route("**/api/transcripts/**", async (route) => {
    const req = route.request();
    const parts = new URL(req.url()).pathname.split("/").slice(3).map(decodeURIComponent); // after /api/transcripts
    const id = parts[0];
    if (req.method() === "GET" && parts.length === 1 && mock.bundles.has(id)) return json(route, mock.bundles.get(id));
    if (req.method() === "POST" && parts.length === 1 && mock.bundles.has(id)) {
      mock.starts.push(id);
      const job = runningJob(id, 0.6);
      mock.jobs = [...mock.jobs.filter((j) => j.assetId !== id), job];
      return json(route, job);
    }
    if (req.method() === "POST" && parts[1] === "analyze") {
      mock.analyze.push({ assetId: id, body: (req.postDataJSON() ?? {}) as { instructions?: string } });
      const job = runningJob(id, 0.6);
      mock.jobs = [...mock.jobs.filter((j) => j.assetId !== id), job];
      return json(route, job);
    }
    if (req.method() === "DELETE" && parts[1] === "job") {
      mock.cancels.push(id);
      mock.jobs = mock.jobs.filter((j) => j.assetId !== id);
      return json(route, { canceled: true });
    }
    return route.fallback();
  });
  await p.route("**/api/text-ai/**", async (route) => {
    const req = route.request();
    if (req.method() === "POST" && req.url().endsWith("/api/text-ai/summary")) {
      mock.summary.push(req.postDataJSON());
      mock.summaryRoute = route; // answered by the test
      return;
    }
    if (req.method() === "DELETE") return json(route, { canceled: 1 });
    return route.fallback();
  });
}

const screen = () => page.evaluate(() => window.__tc().screen);
const waitScreen = (s: string) => page.waitForFunction((x) => window.__tc().screen === x, s);
const project = () => page.evaluate(() => structuredClone(window.chrisCut.store.project)) as Promise<Project>;
/** The project's content (without the view state, which undo does not cover). */
const content = (p: Project) => JSON.stringify({ ...p, editor: undefined });
const nextStep = () => textNextStep(page);
/** The next button's small line, without the shell's "Next step · " in front ("" when it says nothing more). */
const nextWhat = () => textNextWhat(page);
const emit = (e: ServerEvent) => page.evaluate((x) => window.__tc().onEvent(x), e);
/**
 * The proposed cuts as the Text step marks them: cut id → struck (it will be cut) / dotted (it stays).
 * The words carry their key (`data-k`); the journey's review says which cut a key belongs to, and a
 * pause's cut is `pause:<key>`.
 */
const marks = () =>
  page.evaluate(() => {
    const idOf = new Map<string, string>();
    for (const c of window.__tc().journey.review ?? []) for (const k of c.keys) if (!idOf.has(k)) idOf.set(k, c.id);
    const out: Record<string, string> = {};
    for (const el of document.querySelectorAll<HTMLElement>(".script-text .w[data-sug]")) {
      const k = el.dataset.k!;
      const id = el.dataset.sug === "pausa" ? `pause:${k}` : (idOf.get(k) ?? `?:${k}`);
      out[id] = el.dataset.sugOn === "1" ? "struck" : el.dataset.sugOn === "0" ? "dotted" : "other";
    }
    return out;
  });
const struck = async () => Object.entries(await marks()).filter(([, v]) => v === "struck").map(([k]) => k).sort();
/** The first word of a proposed cut, in the text. */
const markEl = async (id: string) => {
  const key = await page.evaluate((x) => window.__tc().journey.review?.find((c) => c.id === x)?.keys[0] ?? null, id);
  expect(key, id).not.toBeNull();
  return page.locator(`.script-text .w[data-sug][data-k="${key}"]`);
};
/** The cut ◀ ▶ are on (its words are outlined). */
const currentCut = () =>
  page.evaluate(() => {
    const el = document.querySelector<HTMLElement>(".script-text .w.sug-cur");
    if (!el) return null;
    const k = el.dataset.k!;
    return el.dataset.sug === "pausa" ? `pause:${k}` : (window.__tc().journey.review?.find((c) => c.keys.includes(k))?.id ?? null);
  });
/** The Text step with the cuts of the review marked. */
async function waitMarks(): Promise<void> {
  await waitScreen("editor");
  await page.locator(".te-sugs.te-sugs-top").waitFor({ state: "visible" });
  await page.locator(".script-text .w[data-sug]").first().waitFor({ state: "attached" });
}
/** The cuts panel above the text: a kind's switch and count, the Pauses field, the counter. */
const kindSwitch = (kind: string) => page.locator(`.te-sugs-top .te-sug-kind[data-act=sug-kind][data-kind=${kind}] input.te-switch`);
const kindCount = (kind: string) => page.locator(`.te-sugs-top .te-sug-kind[data-kind=${kind}] .te-sug-count`).textContent();
const pauseField = () => page.locator('.te-sugs-top [data-act="sug-pause"] .pc-input');
const cutOf = () => page.locator(".te-sugs-top .te-sug-of").textContent();
const pausePref = () => page.evaluate(() => (JSON.parse(localStorage.getItem("chrisCut.textPrefs") ?? "{}") as { pauseCut?: number }).pauseCut);
/** Types a threshold in the Pauses field and leaves it (the value is kept then, not on every key). */
async function typePause(v: string): Promise<void> {
  await pauseField().click();
  await pauseField().fill(v);
  await pauseField().press("Enter");
}
/** "0:24 → 0:19" → seconds after. */
const lengthAfter = async () => {
  const s = (await page.locator(".te-sugs-top .te-sug-len strong").textContent()) ?? "";
  const [m, sec] = s.split(":").map(Number);
  return m * 60 + sec;
};

/** Loads the page (a fresh journey), opens Text mode and waits for both transcripts. */
async function boot(): Promise<void> {
  await page.goto(srv.url);
  await page.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 90_000 });
  await openTextMode(page);
  await page.waitForFunction(() => {
    const tm = window.__tc();
    return tm.screen !== null && new Set(tm.doc().blocks.map((b) => b.assetId)).size === 2;
  });
}

async function toCuts(): Promise<void> {
  await page.evaluate(() => window.__tc().go("cuts"));
  await waitScreen("cuts");
  await page.locator(".tc-cuts").waitFor();
}

const level = (lv: string) => page.locator(`[data-act=cut-level][data-level=${lv}]`);

beforeAll(async () => {
  dir = await freshDir("text-cuts-ui");
  const media = path.join(dir, "media");
  await mkdir(media, { recursive: true });
  for (const [name, color] of [["fala", "0x336699"], ["outra", "0x993366"]]) {
    await runFfmpeg([
      "-f", "lavfi", "-i", `color=c=${color}:s=180x320:r=30:d=12`,
      "-f", "lavfi", "-i", "sine=f=330:d=12:sample_rate=48000",
      "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest",
      path.join(media, `${name}.mp4`),
    ]);
  }
  const cache = path.join(dir, CACHE_DIR, folderName("transcripts"));
  await mkdir(cache, { recursive: true });
  await writeFile(path.join(cache, "fala.json"), JSON.stringify(FALA));
  await writeFile(path.join(cache, "outra.json"), JSON.stringify(OUTRA));
  const file = path.join(dir, "Cortes.chris");
  await writeFile(
    file,
    JSON.stringify({
      format: { aspect: "9:16", width: 180, height: 320, fps: 30 },
      assets: [
        { id: "fala", type: "video", path: "media/fala.mp4" },
        { id: "outra", type: "video", path: "media/outra.mp4" },
      ],
      tracks: [{ id: "v1" }],
      clips: [
        { id: "c1", asset: "fala", track: "v1", start: 0, in: 0, out: 12 },
        { id: "c2", asset: "outra", track: "v1", start: 12, in: 0, out: 12 },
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
    window.__tc = () => (window.chrisCut as unknown as { textMode: TextModeHook }).textMode;
  });
  await mockRoutes(page);
  await boot();
  // The light preview copies are ready, so nothing moves under the clicks.
  await page.waitForFunction(() => document.getElementById("prep")!.hidden, null, { timeout: 60_000 });
}, 120_000);

afterAll(async () => {
  await browser?.close();
  await srv?.close();
});

beforeEach(() => {
  mock.starts = [];
  mock.analyze = [];
  mock.cancels = [];
  mock.summary = [];
});

describe("S2 Cuts", () => {
  it("always opens on Manual: the options are off and next leads to the editor; a level changes the next button", async () => {
    await toCuts();
    expect(await level("manual").getAttribute("aria-checked")).toBe("true");
    expect(await page.locator(".tc-options").getAttribute("class")).toContain("off");
    expect(await page.locator("[data-act=cut-zoom]").isDisabled()).toBe(true);
    expect(await page.locator("[data-act=cut-instructions]").isDisabled()).toBe(true);
    expect(await nextStep()).toBe(t("textCuts.editor"));
    expect(await nextWhat()).toBe(t("textCuts.noAuto"));
    expect(await page.locator(".tc-length strong").textContent()).toBe("0:24");

    await level("light").click();
    expect(await level("light").getAttribute("aria-checked")).toBe("true");
    expect(await level("manual").getAttribute("aria-checked")).toBe("false");
    expect(await page.locator(".tc-options").getAttribute("class")).not.toContain("off");
    expect(await page.locator("[data-act=cut-zoom]").isDisabled()).toBe(false);
    expect(await nextStep()).toBe(t("textCuts.reviewCuts"));
    expect(await nextWhat()).toBe(t("textCuts.aiLooks"));

    // Arrow keys move the choice like a radio group.
    await level("light").focus();
    await page.keyboard.press("ArrowRight");
    expect(await level("standard").getAttribute("aria-checked")).toBe("true");

    // A second visit opens on Manual again.
    await page.evaluate(() => window.__tc().go("editor"));
    await toCuts();
    expect(await level("manual").getAttribute("aria-checked")).toBe("true");
    expect(await nextWhat()).toBe(t("textCuts.noAuto"));
  });

  it("shows the savings and the suggested badge once the AI pass is ready; the badge selects nothing", async () => {
    await toCuts();
    // Repeats and a mistake: Standard is suggested.
    await page.locator(".tc-level[data-level=standard] .tc-badge:not([hidden])").waitFor();
    expect(await page.locator(".tc-badge:not([hidden])").count()).toBe(1);
    expect(await page.locator(".tc-level[data-level=standard] .tc-badge").textContent()).toContain(t("textCuts.suggested"));
    expect(await page.locator(".tc-level[data-level=standard] .tc-badge").getAttribute("data-tip")).toBeTruthy();
    for (const lv of ["light", "standard", "tight"]) expect(await page.locator(`.tc-level[data-level=${lv}] .tc-desc`).textContent()).toMatch(/· −0:0\d/);
    expect(await page.locator(".tc-level[data-level=manual] .tc-desc").textContent()).not.toContain("−");
    await shot("s2-cuts");
    // Suggested is not chosen.
    expect(await level("standard").getAttribute("aria-checked")).toBe("false");
    expect(await level("manual").getAttribute("aria-checked")).toBe("true");
  });

  it("with the pass ready and no instructions, next opens the text with the cuts marked straight away (no loading screen, no request)", async () => {
    await toCuts();
    await page.evaluate(() => {
      window.__sawFinding = false;
      new MutationObserver(() => {
        if (document.querySelector(".tc-finding")) window.__sawFinding = true;
      }).observe(document.body, { subtree: true, childList: true });
    });
    await level("standard").click();
    await page.locator("[data-act=journey-next]").click();
    await waitMarks();
    expect(await page.evaluate(() => window.__sawFinding)).toBe(false);
    expect(mock.analyze).toEqual([]);
    expect(mock.summary).toEqual([]);
    // The editor, on its Cut tab.
    expect(await page.locator("[data-act=text-tab][data-tab=cut]").getAttribute("aria-checked")).toBe("true");
    // Standard strikes the mistake, the filler, the repeat, the laugh and the other file's filler; the off-topic guess stays.
    expect(await struck()).toEqual(["fala:c0", "fala:c1", "fala:c2", "fala:c3", "outra:a1"]);
    expect((await marks())["fala:c4"]).toBe("dotted");
    await shot("s3-text-cuts");
  });
});

describe("The cuts in the editor", () => {
  it("the panel sits above the text with the six kinds; no Suggestions button nor side tab; nothing is cut yet", async () => {
    expect(await screen()).toBe("editor");
    const panel = (await page.locator(".te-sugs.te-sugs-top").boundingBox())!;
    const body = (await page.locator(".script-body").boundingBox())!;
    expect(panel.y + panel.height).toBeLessThanOrEqual(body.y + 1);
    expect(await page.locator(".te-sugs-top .te-sug-kind[data-act=sug-kind]").evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.kind))).toEqual(["pausa", "hesitacao", "som", "repeticao", "erro", "fora"]);
    expect(await page.locator('[data-act="text-suggestions"]').count()).toBe(0);
    expect(await page.locator('.tm-assist [data-act="side-tab"]').count()).toBe(0);
    // The file's header is the text's own; the counter and the arrows are in the panel's last row.
    expect(await page.locator("section.script-block .script-file").first().textContent()).toContain("fala.mp4");
    expect(await cutOf()).toBe(t("script.cutOf", { i: 1, n: 6 }));
    expect(await page.locator(".te-sug-nav [data-act=sug-prev]").isVisible()).toBe(true);
    expect(await page.locator(".te-sug-nav [data-act=sug-next]").isVisible()).toBe(true);
    expect(await page.locator(".te-sug-nav [data-act=sug-dismiss-all]").isVisible()).toBe(true);
    expect(await page.locator(".te-sug-nav [data-act=sug-apply]").textContent()).toBe(tn("script.removeN", 5));
    // Proposed, not applied: every word still plays.
    expect(await page.locator(".script-text .w.cut").count()).toBe(0);
    // One green Finish (the top bar's: no footer row), which applies what is struck and leaves; it says how many.
    expect(await page.locator("#textMode .tm-foot").isVisible()).toBe(false);
    expect(await nextStep()).toBe(t("textShell.finishEdit"));
    expect(await nextWhat()).toBe(tn("textCuts.applies", 5));
    expect(await page.locator("[data-act=journey-back]").count()).toBe(0);
    expect(await page.locator("[data-act=journey-secondary]").count()).toBe(0);
  });

  it("a kind's switch un-strikes all its cuts and updates the length", async () => {
    expect(await screen()).toBe("editor");
    expect(await page.locator(".te-sugs-top .te-sug-len").textContent()).toMatch(/^0:24 → 0:\d\d$/);
    const before = await lengthAfter();
    expect(before).toBeLessThan(24);
    const sw = kindSwitch("hesitacao");
    expect(await sw.isChecked()).toBe(true);
    await sw.uncheck();
    expect(await kindSwitch("hesitacao").isChecked()).toBe(false);
    expect(await struck()).toEqual(["fala:c0", "fala:c2", "fala:c3"]);
    const m = await marks();
    expect([m["fala:c1"], m["outra:a1"]]).toEqual(["dotted", "dotted"]);
    expect(await kindCount("hesitacao")).toBe(t("script.kindStays", { n: 2 }));
    expect(await lengthAfter()).toBeGreaterThan(before);
    expect(await nextWhat()).toBe(tn("textCuts.applies", 3));
    expect(await page.locator(".te-sug-nav [data-act=sug-apply]").textContent()).toBe(tn("script.removeN", 3));
    await kindSwitch("hesitacao").check();
    expect(await struck()).toEqual(["fala:c0", "fala:c1", "fala:c2", "fala:c3", "outra:a1"]);
    expect(await lengthAfter()).toBe(before);
    // A kind with no cuts cannot be switched.
    expect(await kindSwitch("pausa").isDisabled()).toBe(true);
    expect(await kindCount("pausa")).toBe("0");
  });

  it("the Pauses field opens with the last value, re-marks at once and remembers every change, also under 1 s (D1)", async () => {
    // Just the number, in the interface's number format; the default threshold.
    expect(await pauseField().inputValue()).toBe(fmtNumber(10));
    const pauseIds = async () => Object.keys(await marks()).filter((k) => k.startsWith("pause:"));
    /** The lengths (s) of the pauses marked now, as their pills show them ("0.3 s"). */
    const pauseLengths = () => page.locator(".script-text .w.pause[data-sug=pausa]").evaluateAll((els) => els.map((e) => Number.parseFloat(e.textContent ?? "")));
    expect(await pauseIds()).toEqual([]);
    // Typing is not kept key by key: when the field is left (Enter).
    await pauseField().click();
    await pauseField().fill("> 2");
    expect(await pausePref()).not.toBe(2);
    await pauseField().press("Enter");
    await expect.poll(async () => (await pauseIds()).length).toBeGreaterThan(0);
    const at2 = (await pauseIds()).length;
    expect(await pausePref()).toBe(2);
    expect(await pauseField().inputValue()).toBe(fmtNumber(2));
    // Pauses the review did not have follow the level (Standard cuts pauses): struck, and counted by the next button.
    expect((await struck()).filter((k) => k.startsWith("pause:")).length).toBe(at2);
    expect(await kindSwitch("pausa").isChecked()).toBe(true);
    expect(await nextWhat()).toBe(tn("textCuts.applies", 5 + at2));
    // The person's last toggle of the Pauses switch wins from then on: off, and the pauses a new threshold brings stay off.
    await kindSwitch("pausa").uncheck();
    expect((await struck()).filter((k) => k.startsWith("pause:"))).toEqual([]);
    await typePause("5");
    await expect.poll(pausePref).toBe(5);
    await expect.poll(async () => (await pauseIds()).length).toBeLessThan(at2);
    expect((await pauseIds()).length).toBeGreaterThan(0);
    // A value under 1 s: the short pauses of the take are in the text (Clean view too) and marked.
    await typePause("0,3");
    await expect.poll(pausePref).toBe(0.3);
    await expect.poll(async () => (await pauseIds()).length).toBeGreaterThan(at2);
    const lengths = await pauseLengths();
    expect(lengths.some((x) => x < 1)).toBe(true);
    expect(lengths.every((x) => x >= 0.3)).toBe(true);
    expect(await page.locator(".script.texto").getAttribute("class")).toContain("view-clean");
    expect(await page.locator(".script-text .w.pause[data-sug=pausa]").evaluateAll((els) => els.every((e) => e.getClientRects().length > 0))).toBe(true);
    expect(await pauseField().inputValue()).toBe(fmtNumber(0.3));
    // New pauses came in off (the switch was left off); on again strikes them all.
    expect((await struck()).filter((k) => k.startsWith("pause:"))).toEqual([]);
    await kindSwitch("pausa").check();
    expect((await struck()).filter((k) => k.startsWith("pause:")).length).toBe((await pauseIds()).length);
    // Picked from the field's list.
    await page.locator('.te-sugs-top [data-act="sug-pause"] .pc-open').click();
    await page.locator(".ctx-menu.pc-menu").waitFor({ state: "visible" });
    expect(await page.locator(".ctx-menu.pc-menu .ctx-item").allTextContents()).toEqual([0.3, 0.5, 0.75, 1, 1.5, 2, 3, 5, 10].map((v) => `> ${fmtNumber(v, { maximumFractionDigits: 2 })} s`));
    await page.locator(".ctx-menu.pc-menu .ctx-item").nth(7).click(); // > 5 s
    await expect.poll(pausePref).toBe(5);
    await expect.poll(() => pauseField().inputValue()).toBe(fmtNumber(5));
    // Suggest cuts again: the field opens with 5.
    await toCuts();
    await level("standard").click();
    await page.locator("[data-act=journey-next]").click();
    await waitMarks();
    expect(await pauseField().inputValue()).toBe(fmtNumber(5));
    // Back to the default for the next tests.
    await typePause("10");
    await expect.poll(async () => (await pauseIds()).length).toBe(0);
    expect(await pausePref()).toBe(10);
    expect(await struck()).toEqual(["fala:c0", "fala:c1", "fala:c2", "fala:c3", "outra:a1"]);
  });

  it("◀ ▶ walk every cut in order, and wrap", async () => {
    const order = ["fala:c0", "fala:c1", "fala:c2", "fala:c3", "fala:c4", "outra:a1"];
    const n = order.length;
    const of = (i: number) => t("script.cutOf", { i, n });
    // To the first cut, wherever the counter was.
    await page.locator("[data-act=sug-next]").click();
    for (let i = 0; i < n && (await cutOf()) !== of(1); i++) await page.locator("[data-act=sug-next]").click();
    expect(await cutOf()).toBe(of(1));
    const seen: string[] = [];
    for (let i = 0; i < n; i++) {
      seen.push((await currentCut())!);
      expect(await cutOf()).toBe(of(i + 1));
      await page.locator("[data-act=sug-next]").click();
    }
    expect(seen).toEqual(order);
    expect(await currentCut()).toBe("fala:c0");
    expect(await cutOf()).toBe(of(1));
    // The playhead goes with it: the first cut starts at 0.3 s.
    await expect.poll(() => page.evaluate(() => window.chrisCut.state().time)).toBeCloseTo(0.3, 1);
    await page.locator("[data-act=sug-prev]").click();
    expect(await currentCut()).toBe("outra:a1");
    expect(await cutOf()).toBe(of(n));
  });

  it("“Listen without it” plays around the passage and skips it", async () => {
    await (await markEl("fala:c2")).click();
    await page.locator(".te-sugpop").waitFor();
    await page.evaluate(() => {
      window.__times = [];
      window.__sampling = true;
      const loop = () => {
        window.__times.push(window.chrisCut.state().time);
        if (window.__sampling) requestAnimationFrame(loop);
      };
      loop();
    });
    await page.locator(".te-sugpop [data-act=rev-listen]").click();
    await page.waitForFunction(() => window.chrisCut.state().playing);
    await page.waitForFunction(() => !window.chrisCut.state().playing, null, { timeout: 20_000 });
    const all = await page.evaluate(() => ((window.__sampling = false), window.__times));
    await page.keyboard.press("Escape");
    // From the seek to 2 s before the passage on (the playhead was elsewhere before).
    const times = all.slice(all.findIndex((x) => x < 0.5));
    // The passage is 1.8 to 2.6 s: played from 0, never inside it, stopped about 2 s after it.
    expect(times.some((x) => x > 0.5 && x < 1.75)).toBe(true);
    expect(times.filter((x) => x > 1.95 && x < 2.5)).toEqual([]);
    expect(times.some((x) => x > 3)).toBe(true);
    expect(Math.max(...times)).toBeLessThan(5.5);
  });

  it("the popover of one cut: its reason, Esc closes it, Remove cuts that one (one undo)", async () => {
    await (await markEl("fala:c2")).click();
    const pop = page.locator(".te-sugpop");
    await pop.waitFor();
    expect(await pop.textContent()).toContain(t("textCuts.kind.repeticao"));
    expect(await pop.textContent()).toContain("said twice");
    expect(await pop.locator("[data-act]").evaluateAll((els) => els.map((e) => e.getAttribute("data-act")))).toEqual(["rev-listen", "sug-cut", "sug-dismiss"]);
    await shot("s3-cut-popover");
    await page.keyboard.press("Escape");
    await expect.poll(() => pop.count()).toBe(0);
    expect(await screen()).toBe("editor");
    expect((await marks())["fala:c2"]).toBe("struck");
    // Remove: that cut leaves the video now, one undo brings it back (proposed again).
    const before = await project();
    await (await markEl("fala:c2")).click();
    await pop.waitFor();
    await pop.locator("[data-act=sug-cut]").click();
    await expect.poll(async () => (await marks())["fala:c2"]).toBeUndefined();
    expect(await pop.count()).toBe(0);
    expect(content(await project())).not.toBe(content(before));
    expect(await page.evaluate(() => window.__tc().doc().tokens.filter((k) => !k.cut && k.text === "hoje").length)).toBe(1);
    await page.evaluate(() => window.chrisCut.store.undo());
    await expect.poll(async () => content(await project())).toBe(content(before));
    await expect.poll(async () => (await marks())["fala:c2"]).toBe("struck");
    expect(await struck()).toEqual(["fala:c0", "fala:c1", "fala:c2", "fala:c3", "outra:a1"]);
  });

  it("removing one cut leaves the other proposals as they were, also the ones after it in the same clip", async () => {
    const before = await project();
    await (await markEl("fala:c2")).click();
    const pop = page.locator(".te-sugpop");
    await pop.waitFor();
    await pop.locator("[data-act=sug-cut]").click();
    await expect.poll(async () => content(await project())).not.toBe(content(before));
    try {
      // The clip is in two pieces now: the laugh and the goodbye, after the cut, are still proposed.
      await expect.poll(marks).toEqual({ "fala:c0": "struck", "fala:c1": "struck", "fala:c3": "struck", "fala:c4": "dotted", "outra:a1": "struck" });
      expect(await nextWhat()).toBe(tn("textCuts.applies", 4));
    } finally {
      await page.evaluate(() => window.chrisCut.store.undo());
      await expect.poll(async () => content(await project())).toBe(content(before));
    }
  });

  it("Dismiss in the popover leaves that cut in the video and proposes it no more; only that cut changes", async () => {
    const before = await project();
    await expect.poll(async () => (await marks())["fala:c2"]).toBe("struck");
    await (await markEl("fala:c2")).click();
    const pop = page.locator(".te-sugpop");
    await pop.waitFor();
    await pop.locator("[data-act=sug-dismiss]").click();
    await expect.poll(async () => (await marks())["fala:c2"]).toBeUndefined();
    expect(await pop.count()).toBe(0);
    expect(await struck()).toEqual(["fala:c0", "fala:c1", "fala:c3", "outra:a1"]);
    expect(await kindCount("repeticao")).toBe("0");
    expect(await cutOf()).toMatch(new RegExp(`${t("script.cutOf", { i: "@", n: 5 }).replace("@", "\\d")}$`));
    expect(await nextWhat()).toBe(tn("textCuts.applies", 4));
    expect(content(await project())).toBe(content(before));
  });

  it("“Dismiss all” leaves every proposal in the video: Finish leaves Text mode and changes nothing", async () => {
    const before = content(await project());
    await page.locator("[data-act=sug-dismiss-all]").click();
    await expect.poll(async () => Object.keys(await marks())).toEqual([]);
    expect(await page.locator("[data-act=sug-dismiss-all]").isVisible()).toBe(false);
    expect(await page.locator("[data-act=sug-apply]").isDisabled()).toBe(true);
    expect(await page.locator(".te-sugs-top .te-sug-len").isVisible()).toBe(false);
    expect(await cutOf()).toBe("");
    expect(await nextWhat()).toBe("");
    expect(await nextStep()).toBe(t("textShell.finish"));
    await (await textNext(page)).click();
    await page.locator("#textMode").waitFor({ state: "hidden" });
    expect(content(await project())).toBe(before);
    expect(await page.evaluate(() => window.__tc().journey.added.cuts)).toBe(0);
  });

  it("Finish applies every struck cut as one undo and leaves Text mode; the project passes parseProject", async () => {
    // A fresh page: what was dismissed above is proposed again.
    await boot();
    await toCuts();
    await level("standard").click();
    await page.locator("[data-act=cut-zoom]").uncheck();
    await page.locator("[data-act=journey-next]").click();
    await waitMarks();
    expect(await nextStep()).toBe(t("textShell.finishEdit"));
    expect(await nextWhat()).toBe(tn("textCuts.applies", 5));
    const before = await project();
    const depth = await page.evaluate(() => (window.chrisCut.store as unknown as { past: unknown[] }).past.length);
    await (await textNext(page)).click();
    await page.locator("#textMode").waitFor({ state: "hidden" });
    // What this visit added (the toast on leaving).
    expect(await page.evaluate(() => window.__tc().journey.added.cuts)).toBe(5);
    // The cuts are one step of the history.
    expect(await page.evaluate(() => (window.chrisCut.store as unknown as { past: unknown[] }).past.length)).toBe(depth + 1);
    // Back in the text: what was struck is gone from what plays; the off-topic guess stays.
    await page.evaluate(() => window.__tc().go("editor"));
    await waitScreen("editor");
    const after = await project();
    expect(() => parseProject(after)).not.toThrow();
    expect(after.clips.length).toBeGreaterThan(before.clips.length);
    // "Hide the cuts" was off in S2: no zoom.
    expect(after.clips.some((c) => c.autoZoom)).toBe(false);
    const played = await page.evaluate(() => window.__tc().doc().tokens.filter((k) => !k.cut && k.kind !== "pause").map((k) => k.text));
    expect(played).not.toContain("é...");
    expect(played).not.toContain("Ahn");
    expect(played).not.toContain("(risos)");
    expect(played).toContain("Tchau.");
    expect(played.filter((x) => x === "hoje").length).toBe(1);
    // One step back gives the project as it was.
    await page.evaluate(() => window.chrisCut.store.undo());
    await expect.poll(async () => content(await project())).toBe(content(before));
    await page.evaluate(() => window.chrisCut.store.flush());
  });
});

describe("S2b Finding cuts", () => {
  it("waits for a pass still running: counts grow with partial events, the chip after “go on without waiting”, Cancel back to S2 keeps what was found (W8)", async () => {
    mock.bundles.set("outra", { ...OUTRA, analysis: null });
    mock.jobs = [runningJob("outra", 0.7)];
    await boot();
    await toCuts();
    // Not ready: no savings, no badge.
    await page.waitForTimeout(300);
    expect(await page.locator(".tc-badge:not([hidden])").count()).toBe(0);
    expect(await page.locator(".tc-level[data-level=light] .tc-desc").textContent()).not.toContain("−");
    await level("light").click();
    await page.locator("[data-act=journey-next]").click();
    await waitScreen("finding");
    const stage = (k: string) => page.locator(`.tc-finding .ab-stage[data-stage=${k}]`);
    await stage("hesitacao").waitFor();
    expect(await page.locator(".tc-finding .ab-stage").evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.stage))).toEqual(["pausa", "hesitacao", "som"]);
    expect(await stage("pausa").getAttribute("data-state")).toBe("done");
    expect(await stage("hesitacao").getAttribute("data-state")).toBe("running");
    // The ready file's filler is already counted.
    expect(await stage("hesitacao").locator(".ab-stage-detail").textContent()).toMatch(/1$/);
    expect(mock.analyze).toEqual([]);
    expect(await page.locator("[data-act=journey-next]").isDisabled()).toBe(true);

    const partial = (cuts: CutSuggestion[], done: number) =>
      emit({ type: "transcript", assetId: "outra", partial: { assetId: "outra", chunksDone: done, chunksTotal: 2, cuts } });
    await partial([cut("a1", "hesitacao", 4, 4, OUTRA_WORDS, "filler")], 1);
    await page.waitForFunction(() => /2$/.test(document.querySelector('.tc-finding .ab-stage[data-stage=hesitacao] .ab-stage-detail')?.textContent ?? ""));
    await partial([cut("a1", "hesitacao", 4, 4, OUTRA_WORDS, "filler"), cut("a2", "hesitacao", 2, 2, OUTRA_WORDS, "filler")], 1);
    await page.waitForFunction(() => /3$/.test(document.querySelector('.tc-finding .ab-stage[data-stage=hesitacao] .ab-stage-detail')?.textContent ?? ""));
    expect(await page.locator(".tc-finding .sv-mark.sv-wavy").count()).toBeGreaterThanOrEqual(3);
    await shot("s2b-finding");

    // Go on without waiting: “Back to the text”, with the job as a chip at the top.
    expect(await page.locator("[data-act=find-skip]").count()).toBe(0);
    await page.locator("[data-act=journey-back]").click();
    await waitScreen("editor");
    const chip = page.locator('.ab-chip[data-job^="find-cuts"]');
    await chip.waitFor();
    await chip.locator("[data-act=job-open]").click();
    await waitScreen("finding");
    expect(await chip.count()).toBe(0);
    expect(await stage("hesitacao").locator(".ab-stage-detail").textContent()).toMatch(/3$/);

    // Cancel: back to S2, the pass is stopped on the server, what was found stays.
    await page.locator("[data-act=find-cancel]").click();
    await waitScreen("cuts");
    expect(mock.cancels).toEqual(["outra"]);
    const ids = await page.evaluate(() => (window.__tc().journey.review ?? []).map((c) => c.id));
    expect(ids).toContain("outra:a1");
    expect(ids).toContain("outra:a2");
    mock.bundles.clear();
    mock.jobs = [];
  });

  it("with instructions it runs the pass again with them and opens the text with the new cuts marked", async () => {
    await boot();
    await toCuts();
    await level("light").click();
    await page.locator("[data-act=cut-instructions]").fill("keep the jokes");
    await page.locator("[data-act=journey-next]").click();
    await waitScreen("finding");
    await expect.poll(() => mock.analyze.map((a) => a.assetId).sort(), { timeout: 10_000 }).toEqual(["fala", "outra"]);
    expect(mock.analyze.every((a) => a.body.instructions === "keep the jokes")).toBe(true);
    // The old cuts do not count while the pass is redone.
    expect(await page.locator(".tc-finding .ab-stage[data-stage=hesitacao] .ab-stage-detail").textContent()).not.toMatch(/[1-9]$/);

    const at = "2026-12-02T09:00:00.000Z";
    mock.bundles.set("fala", { ...FALA, analysis: { display: {}, cuts: [cut("n1", "hesitacao", 2, 2, FALA_WORDS, "filler")], createdAt: at } });
    mock.bundles.set("outra", { ...OUTRA, analysis: { display: {}, cuts: [cut("n2", "som", 4, 4, OUTRA_WORDS, "noise")], createdAt: at } });
    mock.jobs = [];
    for (const id of ["fala", "outra"]) await emit({ type: "job", job: { ...runningJob(id), status: "done", progress: 1 } });
    await waitMarks();
    expect(await struck()).toEqual(["fala:n1", "outra:n2"]);
    mock.bundles.clear();
  });

  it("a re-pass with instructions that fails: plain reason, no loading footer; the earlier analysis is back for cuts without instructions (9.3 X9)", async () => {
    await boot();
    await toCuts();
    await level("light").click();
    await page.locator("[data-act=cut-instructions]").fill("keep the jokes");
    await page.locator("[data-act=journey-next]").click();
    await waitScreen("finding");
    await expect.poll(() => mock.analyze.map((a) => a.assetId).sort(), { timeout: 10_000 }).toEqual(["fala", "outra"]);
    // The server keeps the earlier analysis and writes why the new pass failed.
    const why = "ECONNREFUSED: no connection to the AI (fake)";
    mock.bundles.set("fala", { ...FALA, analysisError: why });
    mock.bundles.set("outra", { ...OUTRA, analysisError: why });
    mock.jobs = [];
    for (const id of ["fala", "outra"]) await emit({ type: "job", job: { ...runningJob(id), status: "done", progress: 1 } });
    const failed = page.locator(".tc-finding .ab-card.failed");
    await failed.waitFor();
    expect(await failed.textContent()).toContain(t("textCuts.failed", { reason: t("textCuts.noConnection") }));
    expect(await failed.textContent()).not.toContain("ECONNREFUSED");
    expect(await failed.locator("[data-act=busy-retry]").count()).toBe(1);
    // Not loading any more: no spinner on the next button.
    await expect.poll(() => page.locator("[data-act=journey-next].busy").count()).toBe(0);
    expect(await page.locator("[data-act=journey-next]").isDisabled()).toBe(true);

    // Back to the text, Suggest cuts again, Standard without instructions: the pass of every file is ready, straight to the text with its cuts.
    await page.locator("[data-act=journey-back]").click();
    await waitScreen("editor");
    await toCuts();
    await level("standard").click();
    await page.locator("[data-act=cut-instructions]").fill("");
    await page.locator("[data-act=journey-next]").click();
    await waitMarks();
    expect(await struck()).toEqual(["fala:c0", "fala:c1", "fala:c2", "fala:c3", "outra:a1"]);
    mock.bundles.clear();
  });

  it("Summary asks the summary job for the target and marks its cuts in the text", async () => {
    await boot();
    await toCuts();
    const target = page.locator("[data-act=cut-target]");
    const next = page.locator("[data-act=journey-next]");
    await level("summary").click();
    // The video is 0:24: the target starts shorter than it (half, in steps of 5 s).
    expect(await target.inputValue()).toBe("10 s");
    expect(await next.isDisabled()).toBe(false);
    // A target as long as the video cuts nothing: next is off, with its reason.
    await target.fill("30");
    await target.dispatchEvent("change");
    expect(await target.inputValue()).toBe("30 s");
    await expect.poll(() => next.isDisabled()).toBe(true);
    expect(await next.getAttribute("data-tip")).toBe(t("textCuts.targetTooLong", { length: "0:24" }));
    expect(mock.summary).toEqual([]);
    await target.fill("15");
    await target.dispatchEvent("change");
    expect(await target.inputValue()).toBe("15 s");
    await expect.poll(() => next.isDisabled()).toBe(false);
    await next.click();
    await waitScreen("finding");
    await expect.poll(() => mock.summary.length, { timeout: 10_000 }).toBe(1);
    expect(mock.summary[0].targetSeconds).toBe(15);
    expect(mock.analyze).toEqual([]);
    expect(await page.locator(".tc-finding .ab-stage[data-stage=fora]").getAttribute("data-state")).toBe("running");
    const i = await page.evaluate(() => window.__tc().doc().tokens.findIndex((k) => k.text === "Tchau."));
    expect(i).toBeGreaterThan(0);
    await json(mock.summaryRoute!, { job: mock.summary[0].job, revision: "r1", cuts: [{ from: i, to: i, note: "goodbye" }] });
    await waitMarks();
    const m = await marks();
    expect(m["summary:1"]).toBe("struck");
    // The summary replaces the analysis' off-topic guess on the same words.
    expect(m["fala:c4"]).toBeUndefined();
    expect(await kindSwitch("fora").isChecked()).toBe(true);
  });
});

describe("The P0 case", () => {
  it("applying cuts whose first one is the first sentence of a clip at 0 with captions works", async () => {
    await boot();
    // Captions first (the Captions tool creates them, then the editor).
    await page.evaluate(() => window.__tc().go("captions", { alone: true }));
    await waitScreen("captions");
    await page.locator("[data-act=cap-preset]").first().waitFor();
    await page.locator("[data-act=journey-next]").click();
    await waitScreen("editor");
    await expect.poll(async () => (await project()).subtitles.items.length).toBeGreaterThan(0);
    await toCuts();
    await level("standard").click();
    await page.locator("[data-act=journey-next]").click();
    await waitMarks();
    // The first cut is "Olá pessoal." at 0 s.
    expect(Object.keys(await marks())[0]).toBe("fala:c0");
    expect((await marks())["fala:c0"]).toBe("struck");
    const before = await project();
    expect(before.subtitles.items.length).toBeGreaterThan(0);
    // Finish applies them and leaves Text mode.
    await (await textNext(page)).click();
    await page.locator("#textMode").waitFor({ state: "hidden" });
    expect(await page.getByText(t("script.editFailed")).count()).toBe(0);
    await page.evaluate(() => window.__tc().go("editor"));
    await waitScreen("editor");
    const after = await project();
    expect(after).not.toEqual(before);
    expect(() => parseProject(after)).not.toThrow();
    const speech = after.clips.filter((c) => c.asset === "fala").sort((a, b) => a.start - b.start);
    expect(speech[0].start).toBe(0);
    expect(after.subtitles.items.every((it) => !it.clip || after.clips.some((c) => c.id === it.clip))).toBe(true);
    const first = [...after.subtitles.items].sort((a, b) => a.start - b.start)[0];
    expect(first.text).not.toMatch(/Olá/);
    const played = await page.evaluate(() => window.__tc().doc().tokens.filter((k) => !k.cut && k.kind !== "pause").map((k) => k.text));
    expect(played[0]).not.toBe("Olá");
  });

  it("no page errors", () => {
    expect(errors).toEqual([]);
  });
});

describe("Opened alone (More actions) and the badge", () => {
  const steps = () => page.locator(".tm-steps").count();
  const backLabel = () => page.locator("[data-act=journey-back]").textContent();

  beforeAll(async () => {
    // Back to the two whole clips, no captions: the tests above left their edits.
    await page.evaluate(() => {
      const p = structuredClone(window.chrisCut.store.project);
      p.clips = [
        { ...p.clips.find((c) => c.asset === "fala")!, id: "c1", start: 0, in: 0, out: 12 },
        { ...p.clips.find((c) => c.asset === "outra")!, id: "c2", start: 12, in: 0, out: 12 },
      ];
      for (const c of p.clips) delete c.autoZoom;
      p.subtitles = { ...p.subtitles, items: [] };
      window.chrisCut.store.apply(p);
      window.chrisCut.store.flush();
    });
    mock.bundles.clear();
    mock.jobs = [];
    await boot();
  });

  it("the suggested badge uses the star, not the assistant's spark (9.3 X6)", async () => {
    await toCuts();
    await page.locator(".tc-badge:not([hidden])").first().waitFor();
    const svg = await page.locator(".tc-badge:not([hidden]) .ii").first().evaluate((el) => el.innerHTML);
    const as = (name: string, size: number) =>
      page.evaluate((x) => {
        const s = document.createElement("span");
        s.innerHTML = x;
        return s.innerHTML;
      }, icon(name, size));
    expect(svg).toBe(await as("star", 10));
    expect(svg).not.toBe(await as("spark", 10));
  });

  it("S2 alone: no step bar, “Back to the text”, and Manual's next is the editor", async () => {
    await page.evaluate(() => window.__tc().go("cuts", { alone: true }));
    await waitScreen("cuts");
    await page.locator(".tc-cuts").waitFor();
    expect(await steps()).toBe(0);
    expect(await backLabel()).toBe(t("textMore.back"));
    expect(await level("manual").getAttribute("aria-checked")).toBe("true");
    expect(await nextStep()).toBe(t("textCuts.editor"));
    const before = content(await project());
    await page.locator("[data-act=journey-next]").click();
    await waitScreen("editor");
    expect(content(await project())).toBe(before);
    // Back to the text: the editor too.
    await page.evaluate(() => window.__tc().go("cuts", { alone: true }));
    await waitScreen("cuts");
    await page.locator("[data-act=journey-back]").click();
    await waitScreen("editor");
  });

  it("“Fit a length” opens S2 alone on Summary", async () => {
    await page.evaluate(() => window.__tc().go("cuts", { alone: true, level: "summary" }));
    await waitScreen("cuts");
    await page.locator(".tc-cuts").waitFor();
    expect(await level("summary").getAttribute("aria-checked")).toBe("true");
    expect(await level("manual").getAttribute("aria-checked")).toBe("false");
    expect(await steps()).toBe(0);
    await page.evaluate(() => window.__tc().go("editor"));
    await waitScreen("editor");
  });

  it("S2 alone with a level: the editor opens with the cuts marked; “Remove N” applies them in one undo, cuts only", async () => {
    await page.evaluate(() => window.__tc().go("cuts", { alone: true }));
    await waitScreen("cuts");
    await page.locator(".tc-cuts").waitFor();
    expect(await steps()).toBe(0);
    await level("standard").click();
    // "Hide the cuts" on (an earlier test left it off).
    await page.locator("[data-act=cut-zoom]").check();
    // What the screen shows from the click on (the screen, the journey's review, the marks), for the failure to say:
    // under load this read found marks and none struck once, and it could not be made to happen again.
    await page.evaluate(() => {
      const w = window as unknown as { __trail: { at: number; s: string }[]; __trailTimer: ReturnType<typeof setInterval> };
      w.__trail = [];
      const t0 = performance.now();
      const note = () => {
        const review = window.__tc().journey.review;
        const s = JSON.stringify({
          screen: window.__tc().screen,
          review: review ? review.map((c) => c.id + (c.enabled ? "+" : "-")).join(" ") : null,
          marks: [...document.querySelectorAll<HTMLElement>(".script-text .w[data-sug]")].map((e) => `${e.dataset.sug}${e.dataset.sugOn}`).join(" "),
        });
        if (w.__trail.at(-1)?.s !== s) w.__trail.push({ at: Math.round(performance.now() - t0), s });
      };
      note();
      w.__trailTimer = setInterval(note, 20);
    });
    await page.locator("[data-act=journey-next]").click();
    await waitMarks();
    const got = await struck();
    const trail = await page.evaluate(() => {
      const w = window as unknown as { __trail: { at: number; s: string }[]; __trailTimer: ReturnType<typeof setInterval> };
      clearInterval(w.__trailTimer);
      return w.__trail.map((x) => `${x.at} ms ${x.s}`);
    });
    expect(got, `the screen since the click:\n${trail.join("\n")}`).toEqual(["fala:c0", "fala:c1", "fala:c2", "fala:c3", "outra:a1"]);
    expect(await page.locator("[data-act=journey-secondary]").count()).toBe(0);
    const apply = page.locator(".te-sug-nav [data-act=sug-apply]");
    expect(await apply.textContent()).toBe(tn("script.removeN", 5));
    const before = await project();
    const depth = await page.evaluate(() => (window.chrisCut.store as unknown as { past: unknown[] }).past.length);
    await apply.click();
    await expect.poll(async () => (await project()).clips.length).toBeGreaterThan(before.clips.length);
    // Still in the text; what was applied is not proposed any more.
    expect(await screen()).toBe("editor");
    await expect.poll(struck).toEqual([]);
    await expect.poll(() => apply.isDisabled()).toBe(true);
    expect(await page.evaluate(() => (window.chrisCut.store as unknown as { past: unknown[] }).past.length)).toBe(depth + 1);
    const after = await project();
    // "Hide the cuts" was on in S2: the cuts got the alternating zoom in the same step.
    expect(after.clips.some((c) => c.autoZoom)).toBe(true);
    // Cuts only: no captions.
    expect(after.subtitles.items).toEqual([]);
    await page.evaluate(() => window.chrisCut.store.undo());
    await expect.poll(async () => content(await project())).toBe(content(before));
    await page.evaluate(() => window.chrisCut.store.flush());
  });

  it("S2b alone: no “go on without waiting”; Back to the text leaves the pass running as a chip", async () => {
    mock.bundles.set("outra", { ...OUTRA, analysis: null });
    mock.jobs = [runningJob("outra", 0.7)];
    await boot();
    await page.evaluate(() => window.__tc().go("cuts", { alone: true }));
    await waitScreen("cuts");
    await page.locator(".tc-cuts").waitFor();
    await level("light").click();
    await page.locator("[data-act=journey-next]").click();
    await waitScreen("finding");
    await page.locator(".tc-finding .ab-stage[data-stage=hesitacao]").waitFor();
    expect(await steps()).toBe(0);
    expect(await page.locator("[data-act=find-skip]").count()).toBe(0);
    expect(await backLabel()).toBe(t("textMore.back"));
    await page.locator("[data-act=journey-back]").click();
    await waitScreen("editor");
    const chip = page.locator('.ab-chip[data-job^="find-cuts"]');
    await chip.waitFor();
    // The chip brings the screen back, still alone.
    await chip.locator("[data-act=job-open]").click();
    await waitScreen("finding");
    expect(await page.locator("[data-act=find-skip]").count()).toBe(0);
    expect(await steps()).toBe(0);
    await page.locator("[data-act=find-cancel]").click();
    await waitScreen("cuts");
    expect(await steps()).toBe(0);
    mock.bundles.clear();
    mock.jobs = [];
  });

  it("no page errors (alone)", () => {
    expect(errors).toEqual([]);
  });
});
