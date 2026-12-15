/**
 * Text mode, step 2 in the real interface (docs/TEXT-JOURNEY.md, S2, S2b, S2c):
 * S2 always opens on Manual, savings and the "suggested" badge only once the AI pass
 * is ready, the review straight away when nothing has to be asked, S2b for
 * instructions and Summary (the right routes), its counts growing with `partial`
 * events, Cancel and "go on without waiting"; S2c's switches, Pauses field (D1),
 * popover, ◀ ▶, "Listen without it", one-undo next, "Cut nothing", Automatic, and
 * the P0 case (the first sentence of a clip at 0 with captions).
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
import { t, tn } from "../src/i18n/index.js";
import { parseProject, type Project } from "../src/schema/project.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import type { JobSummary, ServerEvent } from "../src/server/types.js";
import { icon } from "../web/src/ui/icons.js";
import { fakeAgent } from "./fake-agent.js";
import { freshDir, openTextMode } from "./helpers.js";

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
  /** POST /api/transcripts/:id of a file whose bundle is mocked (Automatic's AI pass). */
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
    const real = (await (await route.fetch()).json()) as JobSummary[];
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
const nextStep = () => page.locator("[data-act=journey-next] .tm-next-step").textContent();
/** The next button's small line, without the shell's "Next step · " in front. */
const nextWhat = async () => ((await page.locator("[data-act=journey-next] .tm-next-what").textContent()) ?? "").replace(`${t("textShell.nextStep")} · `, "");
const emit = (e: ServerEvent) => page.evaluate((x) => window.__tc().onEvent(x), e);
/** The review's marks: id → struck / dotted. */
const marks = () =>
  page.evaluate(() => {
    const out: Record<string, string> = {};
    for (const el of document.querySelectorAll<HTMLElement>(".tc-review .sv-mark[data-mark]")) out[el.dataset.mark!] = el.classList.contains("sv-struck") ? "struck" : el.classList.contains("sv-dotted") ? "dotted" : "other";
    return out;
  });
const struck = async () => Object.entries(await marks()).filter(([, v]) => v === "struck").map(([k]) => k).sort();
/** "0:24 → 0:19" → seconds after. */
const lengthAfter = async () => {
  const s = (await page.locator(".rev-after").textContent()) ?? "";
  const [m, sec] = s.split(":").map(Number);
  return m * 60 + sec;
};

/** Loads the page (a fresh journey), opens Text mode and waits for both transcripts. */
async function boot(): Promise<void> {
  await page.goto(srv.url);
  await page.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 90_000 });
  // A stand-in for S3 (another package's screen): where "Captions" leads.
  await page.evaluate(() =>
    window.__tc().register({
      id: "captions",
      mount(host) {
        host.append(Object.assign(document.createElement("div"), { className: "fake-captions" }));
        return () => {};
      },
    }),
  );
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
  it("always opens on Manual: the options are off and next leads to Captions; a level changes the next button", async () => {
    await toCuts();
    expect(await level("manual").getAttribute("aria-checked")).toBe("true");
    expect(await page.locator(".tc-options").getAttribute("class")).toContain("off");
    expect(await page.locator("[data-act=cut-zoom]").isDisabled()).toBe(true);
    expect(await page.locator("[data-act=cut-instructions]").isDisabled()).toBe(true);
    expect(await nextStep()).toBe(t("textShell.step3"));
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

  it("with the pass ready and no instructions, next opens the review straight away (no loading screen, no request)", async () => {
    await toCuts();
    await page.evaluate(() => {
      window.__sawFinding = false;
      new MutationObserver(() => {
        if (document.querySelector(".tc-finding")) window.__sawFinding = true;
      }).observe(document.body, { subtree: true, childList: true });
    });
    await level("standard").click();
    await page.locator("[data-act=journey-next]").click();
    await waitScreen("review");
    expect(await page.evaluate(() => window.__sawFinding)).toBe(false);
    expect(mock.analyze).toEqual([]);
    expect(mock.summary).toEqual([]);
    await page.locator(".tc-review .sv-mark[data-mark]").first().waitFor();
    // Standard strikes the mistake, the filler, the repeat, the laugh and the other file's filler; the off-topic guess stays.
    expect(await struck()).toEqual(["fala:c0", "fala:c1", "fala:c2", "fala:c3", "outra:a1"]);
    expect((await marks())["fala:c4"]).toBe("dotted");
    await shot("s2c-review");
  });
});

describe("S2c Review", () => {
  it("the nav row does not repeat the file name the first paragraph's header shows right below", async () => {
    expect(await screen()).toBe("review");
    const header = page.locator(".tc-review .sv-file").first();
    await expect.poll(() => header.isVisible()).toBe(true);
    expect(await header.textContent()).toContain("fala.mp4");
    expect(await page.locator(".tc-review .rev-file").isVisible()).toBe(false);
    // The counter and the arrows keep their place.
    expect(await page.locator("[data-act=rev-next]").isVisible()).toBe(true);
  });

  it("a kind's switch un-strikes all its cuts and updates the length", async () => {
    expect(await screen()).toBe("review");
    expect(await page.locator(".rev-len").textContent()).toMatch(/^0:24 → 0:\d\d$/);
    const before = await lengthAfter();
    expect(before).toBeLessThan(24);
    const sw = page.locator("[data-act=rev-kind][data-kind=hesitacao]");
    expect(await sw.getAttribute("aria-checked")).toBe("true");
    await sw.click();
    expect(await sw.getAttribute("aria-checked")).toBe("false");
    expect(await struck()).toEqual(["fala:c0", "fala:c2", "fala:c3"]);
    const m = await marks();
    expect([m["fala:c1"], m["outra:a1"]]).toEqual(["dotted", "dotted"]);
    expect(await page.locator(".rev-kind[data-kind=hesitacao] .rev-kcount").textContent()).toBe(`2 · ${t("textCuts.stays")}`);
    expect(await lengthAfter()).toBeGreaterThan(before);
    expect(await nextWhat()).toBe(tn("textCuts.applies", 3));
    await sw.click();
    expect(await struck()).toEqual(["fala:c0", "fala:c1", "fala:c2", "fala:c3", "outra:a1"]);
    expect(await lengthAfter()).toBe(before);
    // A kind with no cuts cannot be switched.
    expect(await page.locator("[data-act=rev-kind][data-kind=pausa]").isDisabled()).toBe(true);
  });

  it("the Pauses field opens with the last value, re-marks at once and remembers every change (D1)", async () => {
    const field = page.locator("[data-act=rev-pause]");
    expect(await field.inputValue()).toBe("> 10 s");
    const pauses = async () => Object.keys(await marks()).filter((k) => k.startsWith("pause:")).length;
    expect(await pauses()).toBe(0);
    await field.fill("> 2");
    await page.waitForFunction(() => document.querySelectorAll('.tc-review .sv-mark[data-mark^="pause:"]').length > 0);
    const at2 = await pauses();
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem("chrisCut.textPrefs") ?? "{}").pauseCut)).toBe(2);
    // Pauses follow their switch (on in Standard).
    expect((await struck()).filter((k) => k.startsWith("pause:")).length).toBe(at2);
    await field.fill("> 5");
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem("chrisCut.textPrefs") ?? "{}").pauseCut)).toBe(5);
    expect(await pauses()).toBeLessThan(at2);
    await field.blur();
    expect(await field.inputValue()).toBe("> 5 s");
    // Back to S2 and forward again: the field opens with 5.
    await page.locator("[data-act=journey-back]").click();
    await waitScreen("cuts");
    await level("standard").click();
    await page.locator("[data-act=journey-next]").click();
    await waitScreen("review");
    expect(await page.locator("[data-act=rev-pause]").inputValue()).toBe("> 5 s");
    // Back to the default for the next tests.
    await page.locator("[data-act=rev-pause]").fill("> 10");
    await page.waitForFunction(() => document.querySelectorAll('.tc-review .sv-mark[data-mark^="pause:"]').length === 0);
  });

  it("the popover keeps one cut, cuts it again and closes with Esc", async () => {
    await page.locator('.tc-review .sv-mark[data-mark="fala:c2"]').click();
    const pop = page.locator(".rev-pop");
    await pop.waitFor();
    expect(await pop.textContent()).toContain(t("textCuts.kind.repeticao"));
    expect(await pop.textContent()).toContain("said twice");
    await shot("s2c-popover");
    expect(await page.locator(".rev-of").textContent()).toBe(t("textCuts.cutOf", { i: "3", n: "6" }));
    await pop.locator("[data-act=rev-keep]").click();
    expect((await marks())["fala:c2"]).toBe("dotted");
    expect(await struck()).toEqual(["fala:c0", "fala:c1", "fala:c3", "outra:a1"]);
    // The repeat switch stays on: only that cut changed.
    expect(await page.locator("[data-act=rev-kind][data-kind=repeticao]").getAttribute("aria-checked")).toBe("true");
    await pop.locator("[data-act=rev-cut]").click();
    expect((await marks())["fala:c2"]).toBe("struck");
    await page.keyboard.press("Escape");
    expect(await pop.count()).toBe(0);
    expect(await screen()).toBe("review");
  });

  it("◀ ▶ walk every cut in order, and wrap", async () => {
    const order = ["fala:c0", "fala:c1", "fala:c2", "fala:c3", "fala:c4", "outra:a1"];
    const cur = () => page.evaluate(() => document.querySelector<HTMLElement>(".tc-review .sv-mark.cur")?.dataset.mark ?? null);
    await page.locator('.tc-review .sv-mark[data-mark="fala:c0"]').click();
    await page.keyboard.press("Escape");
    expect(await cur()).toBe("fala:c0");
    const seen: string[] = [];
    for (let i = 0; i < order.length; i++) {
      seen.push((await cur())!);
      expect(await page.locator(".rev-of").textContent()).toBe(t("textCuts.cutOf", { i: String(i + 1), n: String(order.length) }));
      await page.locator("[data-act=rev-next]").click();
    }
    expect(seen).toEqual(order);
    expect(await cur()).toBe("fala:c0");
    await page.locator("[data-act=rev-prev]").click();
    expect(await cur()).toBe("outra:a1");
  });

  it("“Listen without it” plays around the passage and skips it", async () => {
    await page.locator('.tc-review .sv-mark[data-mark="fala:c2"]').click();
    await page.locator(".rev-pop").waitFor();
    await page.evaluate(() => {
      window.__times = [];
      window.__sampling = true;
      const loop = () => {
        window.__times.push(window.chrisCut.state().time);
        if (window.__sampling) requestAnimationFrame(loop);
      };
      loop();
    });
    await page.locator("[data-act=rev-listen]").click();
    await page.waitForFunction(() => window.chrisCut.state().playing);
    await page.waitForFunction(() => !window.chrisCut.state().playing, null, { timeout: 20_000 });
    const all = await page.evaluate(() => ((window.__sampling = false), window.__times));
    // From the seek to 2 s before the passage on (the playhead was elsewhere before).
    const times = all.slice(all.findIndex((x) => x < 0.5));
    // The passage is 1.8 to 2.6 s: played from 0, never inside it, stopped about 2 s after it.
    expect(times.some((x) => x > 0.5 && x < 1.75)).toBe(true);
    expect(times.filter((x) => x > 1.95 && x < 2.5)).toEqual([]);
    expect(times.some((x) => x > 3)).toBe(true);
    expect(Math.max(...times)).toBeLessThan(5.5);
    await page.keyboard.press("Escape");
  });

  it("“Cut nothing” goes to Captions and changes nothing", async () => {
    const before = JSON.stringify(await project());
    await page.locator("[data-act=journey-secondary]").click();
    await waitScreen("captions");
    expect(JSON.stringify(await project())).toBe(before);
  });

  it("next applies every struck cut as one undo; the project passes parseProject", async () => {
    await toCuts();
    await level("standard").click();
    await page.locator("[data-act=cut-zoom]").uncheck();
    await page.locator("[data-act=journey-next]").click();
    await waitScreen("review");
    await page.locator(".tc-review .sv-mark[data-mark]").first().waitFor();
    expect(await nextStep()).toBe(t("textShell.step3"));
    expect(await nextWhat()).toBe(tn("textCuts.applies", 5));
    const before = await project();
    await page.locator("[data-act=journey-next]").click();
    await waitScreen("captions");
    const after = await project();
    expect(() => parseProject(after)).not.toThrow();
    expect(after.clips.length).toBeGreaterThan(before.clips.length);
    // What was struck is gone from what plays; the off-topic guess stays.
    const played = await page.evaluate(() => window.__tc().doc().tokens.filter((k) => !k.cut && k.kind !== "pause").map((k) => k.text));
    expect(played).not.toContain("é...");
    expect(played).not.toContain("Ahn");
    expect(played).not.toContain("(risos)");
    expect(played).toContain("Tchau.");
    expect(played.filter((x) => x === "hoje").length).toBe(1);
    expect(await page.evaluate(() => window.__tc().journey.added.cuts)).toBe(5);
    // One step back gives the project as it was.
    await page.evaluate(() => window.chrisCut.store.undo());
    expect(content(await project())).toBe(content(before));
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

    // Go on without waiting: S3, with the job as a chip at the top.
    await page.locator("[data-act=find-skip]").click();
    await waitScreen("captions");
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

  it("with instructions it runs the pass again with them and opens the review with the new cuts", async () => {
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
    await waitScreen("review");
    await page.locator(".tc-review .sv-mark[data-mark]").first().waitFor();
    expect(await struck()).toEqual(["fala:n1", "outra:n2"]);
    mock.bundles.clear();
  });

  it("a re-pass with instructions that fails: plain reason, no loading footer; the earlier analysis is back for a review without instructions (9.3 X9)", async () => {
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
    // Not loading any more: no spinner on the next button, no percentage on the step.
    await expect.poll(() => page.locator("[data-act=journey-next].busy").count()).toBe(0);
    expect(await page.locator("[data-act=journey-next]").isDisabled()).toBe(true);
    expect(await page.locator(".tm-step-note").count()).toBe(0);

    // Back to S2, Standard without instructions: the pass of every file is ready, straight to S2c with its cuts.
    await page.locator("[data-act=journey-back]").click();
    await waitScreen("cuts");
    await level("standard").click();
    await page.locator("[data-act=cut-instructions]").fill("");
    await page.locator("[data-act=journey-next]").click();
    await waitScreen("review");
    await page.locator(".tc-review .sv-mark[data-mark]").first().waitFor();
    expect(await struck()).toEqual(["fala:c0", "fala:c1", "fala:c2", "fala:c3", "outra:a1"]);
    mock.bundles.clear();
  });

  it("Summary asks the summary job for the target and reviews its cuts", async () => {
    await boot();
    await toCuts();
    await level("summary").click();
    const target = page.locator("[data-act=cut-target]");
    await target.fill("30");
    await target.dispatchEvent("change");
    expect(await target.inputValue()).toBe("30 s");
    await page.locator("[data-act=journey-next]").click();
    await waitScreen("finding");
    await expect.poll(() => mock.summary.length, { timeout: 10_000 }).toBe(1);
    expect(mock.summary[0].targetSeconds).toBe(30);
    expect(mock.analyze).toEqual([]);
    expect(await page.locator(".tc-finding .ab-stage[data-stage=fora]").getAttribute("data-state")).toBe("running");
    const i = await page.evaluate(() => window.__tc().doc().tokens.findIndex((k) => k.text === "Tchau."));
    expect(i).toBeGreaterThan(0);
    await json(mock.summaryRoute!, { job: mock.summary[0].job, revision: "r1", cuts: [{ from: i, to: i, note: "goodbye" }] });
    await waitScreen("review");
    await page.locator(".tc-review .sv-mark[data-mark]").first().waitFor();
    const m = await marks();
    expect(m["summary:1"]).toBe("struck");
    // The summary replaces the analysis' off-topic guess on the same words.
    expect(m["fala:c4"]).toBeUndefined();
    expect(await page.locator("[data-act=rev-kind][data-kind=fora]").getAttribute("aria-checked")).toBe("true");
  });
});

describe("Automatic and the P0 case", () => {
  it("Automatic: next applies the cuts and creates the captions in one edit, then the editor", async () => {
    await boot();
    await page.evaluate(() => (window.__tc().journey.mode = "auto"));
    await toCuts();
    await level("light").click();
    await page.locator("[data-act=journey-next]").click();
    await waitScreen("review");
    await page.locator(".tc-review .sv-mark[data-mark]").first().waitFor();
    expect(await nextStep()).toBe(t("textCuts.editor"));
    expect(await nextWhat()).toBe(tn("textCuts.appliesAuto", 3));
    const before = await project();
    expect(before.subtitles?.items ?? []).toEqual([]);
    await page.locator("[data-act=journey-next]").click();
    await waitScreen("editor");
    const after = await project();
    expect(() => parseProject(after)).not.toThrow();
    expect(after.subtitles.items.length).toBeGreaterThan(0);
    expect(after.subtitles.items.every((it) => !it.clip || after.clips.some((c) => c.id === it.clip))).toBe(true);
    expect(after.subtitles.items.some((it) => it.clip)).toBe(true);
    expect(after.subtitles.items.map((it) => it.text).join(" ")).not.toContain("é...");
    const added = await page.evaluate(() => window.__tc().journey.added);
    expect(added.cuts).toBe(3);
    expect(added.captions).toBeGreaterThan(0);
    // One undo removes both.
    await page.evaluate(() => window.chrisCut.store.undo());
    expect(content(await project())).toBe(content(before));
    await page.evaluate(() => window.chrisCut.store.redo());
    expect(content(await project())).toBe(content(after));
    await page.evaluate(() => window.chrisCut.store.flush());
  });

  it("applying a review whose first cut is the first sentence of a clip at 0 with captions works", async () => {
    await boot();
    await toCuts();
    await level("standard").click();
    await page.locator("[data-act=journey-next]").click();
    await waitScreen("review");
    await page.locator(".tc-review .sv-mark[data-mark]").first().waitFor();
    // The first cut is "Olá pessoal." at 0 s.
    expect(await page.evaluate(() => document.querySelector<HTMLElement>(".tc-review .sv-mark[data-mark]")?.dataset.mark)).toBe("fala:c0");
    expect((await marks())["fala:c0"]).toBe("struck");
    const before = await project();
    expect(before.subtitles.items.length).toBeGreaterThan(0);
    await page.locator("[data-act=journey-next]").click();
    await waitScreen("captions");
    expect(await page.getByText(t("script.editFailed")).count()).toBe(0);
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

describe("Opened alone (More actions), the badge and Automatic end to end", () => {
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

  it("S2c alone: no step bar and no “Cut nothing”; next applies in one undo and opens the editor", async () => {
    await page.evaluate(() => window.__tc().go("cuts", { alone: true }));
    await waitScreen("cuts");
    await page.locator(".tc-cuts").waitFor();
    await level("standard").click();
    await page.locator("[data-act=journey-next]").click();
    await waitScreen("review");
    await page.locator(".tc-review .sv-mark[data-mark]").first().waitFor();
    expect(await steps()).toBe(0);
    expect(await page.locator("[data-act=journey-secondary]").count()).toBe(0);
    expect(await backLabel()).toBe(t("textMore.back"));
    expect(await nextStep()).toBe(t("textCuts.editor"));
    const before = await project();
    await page.locator("[data-act=journey-next]").click();
    await waitScreen("editor");
    const after = await project();
    expect(after.clips.length).toBeGreaterThan(before.clips.length);
    // No captions: alone is not Automatic.
    expect(after.subtitles.items).toEqual([]);
    await page.evaluate(() => window.chrisCut.store.undo());
    expect(content(await project())).toBe(content(before));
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

  it("Automatic end to end: S0 → S0b → S2c opens by itself → next → the editor with cuts and captions in one undo", async () => {
    await boot();
    await page.evaluate(() => window.__tc().go("start"));
    await waitScreen("start");
    expect(await page.locator("[data-act=start-auto]").isDisabled()).toBe(false);
    const before = await project();
    expect(before.subtitles.items).toEqual([]);
    await page.locator("[data-act=start-auto]").click();
    // Both files are transcribed and analysed: the review opens by itself.
    await waitScreen("review");
    await page.locator(".tc-review .sv-mark[data-mark]").first().waitFor();
    expect(await nextStep()).toBe(t("textCuts.editor"));
    await page.locator("[data-act=journey-next]").click();
    await waitScreen("editor");
    const after = await project();
    expect(() => parseProject(after)).not.toThrow();
    expect(after.clips.length).toBeGreaterThan(before.clips.length);
    expect(after.subtitles.items.length).toBeGreaterThan(0);
    await page.evaluate(() => window.chrisCut.store.undo());
    expect(content(await project())).toBe(content(before));
    await page.evaluate(() => window.chrisCut.store.flush());
  });

  it("Automatic “Cut nothing”: the captions only, in one undo, then the editor (9.3 X7)", async () => {
    await boot();
    await page.evaluate(() => window.__tc().go("start"));
    await waitScreen("start");
    await page.locator("[data-act=start-auto]").click();
    await waitScreen("review");
    await page.locator(".tc-review .sv-mark[data-mark]").first().waitFor();
    const before = await project();
    await page.locator("[data-act=journey-secondary]").click();
    await waitScreen("editor");
    const after = await project();
    expect(JSON.stringify(after.clips)).toBe(JSON.stringify(before.clips));
    expect(after.subtitles.items.length).toBeGreaterThan(0);
    expect(after.subtitles.items.map((it) => it.text).join(" ")).toContain("é...");
    // What was not applied waits in the editor's Suggestions, switched off.
    const review = await page.evaluate(() => window.__tc().journey.review ?? []);
    expect(review.length).toBeGreaterThan(0);
    expect(review.every((c) => !c.enabled)).toBe(true);
    await page.evaluate(() => window.chrisCut.store.undo());
    expect(content(await project())).toBe(content(before));
    await page.evaluate(() => window.chrisCut.store.flush());
  });

  it("Automatic: an AI pass that fails shows its reason and Try again in the busy card; the review does not open by itself", async () => {
    mock.bundles.set("outra", { ...OUTRA, analysis: null });
    mock.jobs = [];
    await boot();
    await page.evaluate(() => window.__tc().go("start"));
    await waitScreen("start");
    await page.locator("[data-act=start-auto]").click();
    await waitScreen("auto");
    // outra is transcribed but has no analysis: only its AI pass runs.
    await expect.poll(() => mock.starts).toEqual(["outra"]);
    // It fails: the server keeps the transcript and ends the job as done, with the reason.
    mock.jobs = [];
    await emit({ type: "job", job: { ...runningJob("outra"), status: "done", progress: 1, result: { assetId: "outra", analysis: false, analysisError: "ECONNREFUSED: no connection to the AI (fake)" } } });
    const failed = page.locator(".tsa-auto .ab-card.failed");
    await failed.waitFor();
    expect(await failed.textContent()).toContain(t("textCuts.failed", { reason: t("textCuts.noConnection") }));
    expect(await failed.locator("[data-act=busy-retry]").count()).toBe(1);
    expect(await failed.locator("[data-act=auto-steps]").count()).toBe(1);
    // Well past the grace of a pass that ended: still here, and the next button is not loading.
    await page.waitForTimeout(2500);
    expect(await screen()).toBe("auto");
    expect(await page.locator("[data-act=journey-next].busy").count()).toBe(0);
    // Try again runs the pass again; once it answers, the review opens by itself.
    await failed.locator("[data-act=busy-retry]").click();
    await expect.poll(() => mock.starts).toEqual(["outra", "outra"]);
    expect(await page.locator(".tsa-auto .ab-card.failed").count()).toBe(0);
    mock.jobs = [];
    mock.bundles.set("outra", OUTRA);
    await emit({ type: "job", job: { ...runningJob("outra"), status: "done", progress: 1, result: { assetId: "outra", analysis: true } } });
    await emit({ type: "transcript", assetId: "outra" });
    await waitScreen("review");
    await page.locator(".tc-review .sv-mark[data-mark]").first().waitFor();
    expect(await struck()).toContain("outra:a1");
    mock.bundles.clear();
    mock.jobs = [];
  });

  it("no page errors (alone and Automatic)", () => {
    expect(errors).toEqual([]);
  });
});
