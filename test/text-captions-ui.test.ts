/**
 * The Captions tool (S3, opened alone from the editor) and the editor's Captions tab (E2) in the real interface
 * (docs/TEXT-JOURNEY.md S3, E2, 6.4): the caption style panel under "How to caption?",
 * the look starting from the last one used (D2), Next creating linked captions for
 * every speech clip in one undo, "No captions" creating none, key words row by row
 * (with Cancel) from a fake model, and the Captions tab: the list as captions appear,
 * typing that fixes the text without touching a clip, Enter / Backspace to split and
 * join, "Next long line", key words and back to full captions, and Translate
 * (the captions in another language, key words included). The model is always a fake `agentQuery`.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { runFfmpeg } from "../src/core/ffmpeg.js";
import { folderName } from "../src/core/folder-names.js";
import { CACHE_DIR } from "../src/core/proxy.js";
import type { Transcript } from "../src/core/transcript.js";
import { t } from "../src/i18n/index.js";
import { frameSize, type Project } from "../src/schema/project.js";
import type { AgentQuery } from "../src/server/chat.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import { UserSettings } from "../src/server/settings.js";
import { closeTextMode, freshDir, openTextMode } from "./helpers.js";

const FALA = ["Olá", "pessoal,", "hoje", "vamos", "falar", "de", "edição.", "É", "muito", "mais", "fácil", "do", "que", "parece."];
const OUTRA = ["Depois", "vem", "a", "ordem", "e", "pronto."];
function transcript(assetId: string, texts: string[]): Transcript {
  return {
    assetId,
    language: "pt",
    duration: 10,
    model: "test",
    createdAt: "2026-01-01T00:00:00Z",
    words: texts.map((text, i) => ({ id: i, text, start: 0.3 + i * 0.6, end: 0.7 + i * 0.6, type: "word" as const })),
  };
}

// ---- the fake model: answers the key words when the test lets it, or is aborted
let kwWords: number[] = [];
let release: (() => void) | null = null;
let aborted = 0;
let asked = 0;
/** The translator's answer: "EN " before each caption (a key word without its «in: …» sentence). */
function translated(prompt: string): { items: { i: number; text: string }[] } {
  const body = /<captions>\n([\s\S]*?)\n<\/captions>/.exec(prompt)![1];
  return {
    items: body.split("\n").map((l) => {
      const m = /^(\d+): (.*?)(?:  «in: .*»)?$/.exec(l)!;
      return { i: Number(m[1]), text: `EN ${m[2]}` };
    }),
  };
}
let translatePrompts: string[] = [];
const model: AgentQuery = (params) =>
  (async function* () {
    asked++;
    yield { type: "system", subtype: "init", session_id: "s" } as unknown as SDKMessage;
    if (typeof params.prompt === "string" && params.prompt.includes("<captions>")) {
      translatePrompts.push(params.prompt);
      yield { type: "result", subtype: "success", is_error: false, result: "", structured_output: translated(params.prompt), session_id: "s" } as unknown as SDKMessage;
      return;
    }
    const signal = params.options.abortController?.signal;
    const ok = await new Promise<boolean>((r) => {
      release = () => r(true);
      signal?.addEventListener("abort", () => r(false), { once: true });
    });
    release = null;
    if (!ok) {
      aborted++;
      throw new Error("aborted by the client");
    }
    yield { type: "result", subtype: "success", is_error: false, result: "", structured_output: { words: kwWords }, session_id: "s" } as unknown as SDKMessage;
  })();

interface TextModeHook {
  isOpen: boolean;
  screen: string | null;
  go(screen: string, params?: Record<string, unknown>): void;
  doc(): { tokens: { key: string; kind: string; text: string; cut: boolean; clipId: string; start: number; end: number; wordId?: number; br?: boolean }[] };
  register(m: { id: string; mount(host: HTMLElement, ctx: unknown): () => void }): void;
  journey: { added: { cuts: number; captions: number; jumpZoom: boolean }; level: string };
}
declare global {
  interface Window {
    __tmc: () => TextModeHook;
  }
}

let dir: string;
let srv: RunningServer;
let browser: Browser;
let page: Page;
const errors: string[] = [];
const shotDir = process.env.TEXT_SHOTS;
/** The width of S3's style panel at this window's size. */
let s3PanelWidth = 0;

/** The project's content: its view state (`editor`, written as Text mode opens and closes) is not part of an edit. */
const project = () => page.evaluate(() => ({ ...window.chrisCut.store.project, editor: undefined })) as Promise<Project>;
const screen = () => page.evaluate(() => window.__tmc().screen);
const undo = () => page.evaluate(() => window.chrisCut.store.undo());
/** Applies a project (one undo step), as an edit elsewhere would. */
const applyProject = (p: Project) => page.evaluate((x) => window.chrisCut.store.apply(x), p);
const withoutCaptions = (p: Project): Project => ({ ...p, assets: p.assets.map((a) => ({ ...a, transcriptEdits: undefined })), subtitles: { ...p.subtitles, items: [] } });
/** The script tokens of the played words (as the server and the shell number them). */
const words = () => page.evaluate(() => window.__tmc().doc().tokens.map((k, i) => ({ ...k, i })).filter((k) => k.kind === "word" && !k.cut));

beforeAll(async () => {
  dir = await freshDir("text-captions-ui");
  const media = path.join(dir, "media");
  await mkdir(media, { recursive: true });
  for (const [name, color] of [["fala", "0x336699"], ["outra", "0x993366"]]) {
    await runFfmpeg([
      "-f", "lavfi", "-i", `color=c=${color}:s=180x320:r=30:d=10`,
      "-f", "lavfi", "-i", "sine=f=330:d=10:sample_rate=48000",
      "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest",
      path.join(media, `${name}.mp4`),
    ]);
  }
  const cache = path.join(dir, CACHE_DIR, folderName("transcripts"));
  await mkdir(cache, { recursive: true });
  await writeFile(path.join(cache, "fala.json"), JSON.stringify({ transcript: transcript("fala", FALA), analysis: null }));
  await writeFile(path.join(cache, "outra.json"), JSON.stringify({ transcript: transcript("outra", OUTRA), analysis: null }));
  const file = path.join(dir, "Legendas.chris");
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
        { id: "c1", asset: "fala", track: "v1", start: 0, in: 0, out: 9 },
        { id: "c2", asset: "outra", track: "v1", start: 9, in: 0, out: 4 },
      ],
    }),
  );
  const settings = await new UserSettings(path.join(dir, "user", "settings.json")).load();
  srv = await startServer({ projectFile: file, port: 0, log: false, settings, renderHyperframes: false, encoderProbe: async () => false, agentQuery: (p, h) => model(p, h), agentAuthStatus: async () => ({ loggedIn: true, authMethod: "claude.ai" }) });
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1360, height: 900 } });
  page.on("pageerror", (e) => errors.push(e.message));
  const isSettingsWrite = (r: { method(): string; url(): string }) => r.method() === "PUT" && new URL(r.url()).pathname === "/api/settings";
  page.on("request", (r) => void (isSettingsWrite(r) && settingsWrites++));
  page.on("requestfinished", (r) => void (isSettingsWrite(r) && settingsWrites--));
  page.on("requestfailed", (r) => void (isSettingsWrite(r) && settingsWrites--));
  page.on("dialog", (d) => void d.accept());
  await page.addInitScript(() => {
    localStorage.setItem("chrisCut.chatOpen", "0");
    window.__tmc = () => (window.chrisCut as unknown as { textMode: TextModeHook }).textMode;
  });
  await page.goto(srv.url);
  await page.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 90_000 });
  await page.waitForFunction(() => document.getElementById("save")!.classList.contains("saved"), null, { timeout: 60_000 });
  await openTextMode(page);
  // Both files' transcripts are loaded by the shell.
  await page.waitForFunction(() => new Set(window.__tmc().doc().tokens.map((k) => k.clipId)).size === 2, null, { timeout: 20_000 });
}, 120_000);

afterAll(async () => {
  await browser?.close();
  await srv?.close();
});

/** Steps in the undo history. */
const history = () => page.evaluate(() => (window.chrisCut.store as unknown as { past: unknown[] }).past.length);

/** The size of the last look used (D2), as the settings keep it. */
const lastSize = () =>
  page.evaluate(async () => ((await (await fetch("/api/settings")).json()) as { captionStyleLast?: { style: { fontSize?: number } } }).captionStyleLast?.style.fontSize);

/** Settings writes (PUT /api/settings) the page has sent and not seen answered yet. */
let settingsWrites = 0;

/**
 * Waits until the app has written the last look of the latest style change (D2:
 * `rememberCaptionStyle` writes it 800 ms after the change, debounced): a write
 * still waiting would land after a reset made now and put an earlier test's look
 * back (e.g. a 64 px font on this 180 px frame: one word per caption).
 */
async function lastLookSettled(): Promise<void> {
  await page.waitForTimeout(1_200);
  // (Called from hooks too, where expect.poll is not allowed.)
  for (const until = Date.now() + 10_000; settingsWrites > 0; ) {
    if (Date.now() > until) throw new Error("a settings write never finished");
    await page.waitForTimeout(50);
  }
}

/** The default saved style's look, as the settings keep it. */
const defaultLook = () =>
  page.evaluate(async () => {
    const v = (await (await fetch("/api/settings")).json()) as { captionStyles?: { id: string; style: unknown }[]; captionStyleDefault?: string };
    return (v.captionStyles?.find((x) => x.id === v.captionStyleDefault) ?? v.captionStyles?.[0])?.style ?? null;
  });
const lastLook = () => page.evaluate(async () => ((await (await fetch("/api/settings")).json()) as { captionStyleLast?: unknown }).captionStyleLast ?? null);

/** The last look used (D2) is the default style again, as on a first run (the Captions tab's tests start from it). */
async function lastLookIsTheDefault(): Promise<void> {
  await lastLookSettled();
  await page.evaluate(async () => {
    const v = (await (await fetch("/api/settings")).json()) as { captionStyles?: { id: string; style: unknown }[]; captionStyleDefault?: string };
    const def = v.captionStyles?.find((x) => x.id === v.captionStyleDefault) ?? v.captionStyles?.[0];
    if (def) await fetch("/api/settings", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ captionStyleLast: def.style }) });
  });
}

/**
 * Makes the last look used (D2) differ from the project's and starts a new journey:
 * the person used a bigger size (remembered), then the project went back to its own
 * look under another name (a change of project is not remembered). Returns that size.
 */
async function lastLookDiffers(more: number): Promise<number> {
  const p = await project();
  const size = p.subtitles.style.fontSize + more;
  await applyProject({ ...p, subtitles: { ...p.subtitles, style: { ...p.subtitles.style, fontSize: size } } });
  await expect.poll(lastSize, { timeout: 10_000 }).toBe(size);
  await applyProject({ ...p, name: `${p.name ?? ""}+` });
  await page.evaluate(() => (window.__tmc() as unknown as { journeys: Map<string, unknown> }).journeys.clear());
  return size;
}

/** The Captions tool (More actions › Caption style): opened alone, it ends in the editor. */
async function openCaptions(): Promise<void> {
  await page.evaluate(() => window.__tmc().go("captions", { alone: true }));
  await page.locator(".tm-screen-captions .s3 .csp").waitFor();
  // The pointer left by an earlier click must not rest on an animation card: hovering one
  // previews it on the project (a transient), which would be read as the project's look.
  await page.mouse.move(1, 1);
}

describe("S3 Captions: what and how", () => {
  afterAll(async () => {
    await lastLookIsTheDefault();
  });

  it("the style panel under 'How to caption?' with Everything chosen; the look starts from the default style (D2); the footer leads back to the editor", async () => {
    await openCaptions();
    expect(await page.locator(".s3-title").textContent()).toBe(t("textCaptions.title"));
    const whats = page.locator("[data-act=cap-what]");
    expect(await whats.evaluateAll((els) => els.map((e) => [(e as HTMLElement).dataset.what, e.textContent, e.getAttribute("aria-checked")]))).toEqual([
      ["all", t("textCaptions.all"), "true"],
      ["keywords", t("textCaptions.keywords"), "false"],
      ["none", t("textCaptions.none"), "false"],
    ]);
    // The four sections of P5's panel, in order.
    expect(await page.locator(".s3 .csp-sec").evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.sec))).toEqual(["styles", "lines", "animation", "text"]);
    // D2: no captions yet and no last look: the default style ("My style") is the look in use, not "Custom".
    await expect.poll(() => page.locator(".s3 [data-act=cap-preset].on").getAttribute("data-id")).toBe("mine");
    // No step bar; the footer: “Back to the text” and next → the editor (no secondary).
    expect(await page.locator(".tm-steps").count()).toBe(0);
    expect(await page.locator("[data-act=journey-back]").textContent()).toContain(t("textMore.back"));
    expect(await page.locator("[data-act=journey-secondary]").count()).toBe(0);
    expect(await page.locator("[data-act=journey-next] .tm-next-step").textContent()).toBe(t("textCaptions.editor"));
    expect(await page.locator("[data-act=journey-next] .tm-next-what").textContent()).toBe(`${t("textShell.nextStep")} · ${t("textCaptions.creates")}`);
    if (shotDir) await page.screenshot({ path: path.join(shotDir, "s3-captions.png") });
    // The panel's width in S3 (the language test below lays the panel out at it).
    s3PanelWidth = await page.locator(".s3 .csp").evaluate((e) => e.clientWidth);
    // Chips of this step.
    expect(await page.locator("[data-act=assistant-chip]").allTextContents()).toEqual([t("textCaptions.chipReels"), t("textCaptions.chipAnimation"), t("textCaptions.chipNumbers")]);
    // "No captions": the rest is dimmed; next goes back to the editor making none; Everything again undoes it.
    await page.locator("[data-act=cap-what][data-what=none]").click();
    expect(await page.locator(".s3-body").evaluate((e) => e.classList.contains("dim") && (e as HTMLElement).inert)).toBe(true);
    expect(await page.locator("[data-act=journey-next] .tm-next-what").textContent()).toBe(`${t("textShell.nextStep")} · ${t("textCaptions.noCaptions")}`);
    expect(await page.locator("[data-act=journey-next] .tm-next-step").textContent()).toBe(t("textCaptions.editor"));
    await page.locator("[data-act=cap-what][data-what=all]").click();
    expect(await page.locator(".s3-body").evaluate((e) => e.classList.contains("dim"))).toBe(false);
    // Clicking a style card is one undo step and changes the look on the project.
    const before = await project();
    await page.locator(".s3 [data-act=cap-preset][data-id=box]").click();
    await expect.poll(async () => (await project()).subtitles.style.backgroundColor).toBeTruthy();
    expect((await project()).subtitles.items).toEqual([]);
    await undo();
    await expect.poll(async () => JSON.stringify((await project()).subtitles.style)).toBe(JSON.stringify(before.subtitles.style));
    expect(errors).toEqual([]);
  });

  it("the caption on screen is framed with its handles at once, with no click; alignment keeps the box in place; Height and ↑/↓ move it by 1% of the frame (one undo each)", async () => {
    // At 0 s no caption shows (the first word starts at 0.3 s): the step moves to one and frames its draft.
    await page.evaluate(() => window.chrisCut.store.select(null));
    await page.evaluate(() => window.chrisCut.seek(0));
    await openCaptions();
    await expect.poll(() => page.locator(".sub-box").isVisible()).toBe(true);
    expect(await page.evaluate(() => (window.chrisCut.store as unknown as { selection: unknown }).selection)).toBeNull();
    expect((await project()).subtitles.items).toEqual([]);

    const before = await project();
    const st = before.subtitles.style;
    const { width, height } = frameSize(before);
    expect(st.align).toBe("center");
    if (shotDir) {
      await page.locator(".s3 .csp-align").scrollIntoViewIfNeeded();
      await page.screenshot({ path: path.join(shotDir, "s3-captions-place.png") });
    }
    expect(await page.locator(".s3 [data-act=cap-align]").evaluateAll((els) => els.map((e) => [(e as HTMLElement).dataset.align, e.getAttribute("aria-checked")]))).toEqual([
      ["left", "false"],
      ["center", "true"],
      ["right", "false"],
    ]);
    // Left: the anchor goes to the box's left edge, so the lines do not jump.
    const maxW = st.maxWidth ?? width * 0.85;
    const cx = st.x ?? width / 2;
    await page.locator(".s3 [data-act=cap-align][data-align=left]").click();
    await expect.poll(async () => (await project()).subtitles.style.align).toBe("left");
    expect((await project()).subtitles.style.x).toBe(Math.round(cx - maxW / 2));
    await expect.poll(() => page.locator(".s3 [data-act=cap-align][data-align=left]").getAttribute("aria-checked")).toBe("true");
    await undo();
    await expect.poll(async () => JSON.stringify((await project()).subtitles.style)).toBe(JSON.stringify(st));

    // Height: the baseline as a % of the frame from the bottom; ↑ raises it by 1%, ↓ lowers it.
    const pct = (y: number) => Math.round(((height - y) / height) * 1000) / 10;
    const yOf = (p: number) => Math.round(height - (p / 100) * height);
    const y0 = st.y ?? height * 0.8;
    await expect.poll(() => page.locator(".s3 .cs-height .sc-in").first().inputValue()).toBe(String(pct(y0)));
    await page.locator(".s3 [data-act=cap-up]").click();
    await expect.poll(async () => (await project()).subtitles.style.y).toBe(yOf(pct(y0) + 1));
    const y1 = (await project()).subtitles.style.y!;
    await expect.poll(() => page.locator(".s3 .cs-height .sc-in").first().inputValue()).toBe(String(pct(y1)));
    await page.locator(".s3 [data-act=cap-down]").click();
    await expect.poll(async () => (await project()).subtitles.style.y).toBe(yOf(pct(y1) - 1));
    // A number typed in the field puts the captions there.
    const field = page.locator(".s3 .cs-height .sc-in").first();
    await field.fill("50");
    await field.press("Enter");
    await expect.poll(async () => (await project()).subtitles.style.y).toBe(yOf(50));
    await undo();
    await undo();
    await undo();
    await expect.poll(async () => JSON.stringify((await project()).subtitles.style)).toBe(JSON.stringify(st));
    expect((await project()).subtitles.items).toEqual([]);
    await lastLookIsTheDefault();
    expect(errors).toEqual([]);
  });

  it("Next creates linked captions for every speech clip in one undo step, and goes back to the editor", async () => {
    await openCaptions();
    const before = await project();
    expect(before.subtitles.items).toEqual([]);
    await page.locator("[data-act=journey-next]").click();
    await expect.poll(screen).toBe("editor");
    // Captions made: the Captions tool again shows the look alone (nothing to choose), and its next is the editor.
    await openCaptions();
    expect(await page.locator("[data-act=cap-what]").first().isVisible()).toBe(false);
    expect(await page.locator("[data-act=journey-next] .tm-next-step").textContent()).toBe(t("textCaptions.editor"));
    expect(await page.locator("[data-act=journey-next] .tm-next-what").textContent()).toBe(t("textShell.nextStep"));
    const after = await project();
    expect(after.clips).toEqual(before.clips);
    expect(after.subtitles.items.length).toBeGreaterThan(2);
    expect(after.subtitles.items.every((it) => it.clip === "c1" || it.clip === "c2")).toBe(true);
    expect(new Set(after.subtitles.items.map((it) => it.clip))).toEqual(new Set(["c1", "c2"]));
    expect(after.subtitles.items.flatMap((it) => it.words!.map((w) => w.text))).toEqual([...FALA, ...OUTRA]);
    expect(after.subtitles.hidden).toBe(false);
    expect(await page.evaluate(() => window.__tmc().journey.added.captions)).toBe(after.subtitles.items.length);
    await undo();
    await expect.poll(async () => JSON.stringify(await project())).toBe(JSON.stringify(before));
  });

  it("opening Captions applies nothing: the starting look (D2) waits in the panel; Back and 'No captions' leave the project and its undo history as they were", async () => {
    const size = await lastLookDiffers(7);
    const before = JSON.stringify(await project());
    const steps = await history();
    await openCaptions();
    // The panel shows the last look used; the project does not have it.
    await expect.poll(() => page.locator(".s3 .cs-size .sc-in").first().inputValue()).toBe(String(size));
    expect(JSON.stringify(await project())).toBe(before);
    expect(await history()).toBe(steps);
    // Back (to the text): nothing reaches the project.
    await page.locator("[data-act=journey-back]").click();
    await expect.poll(screen).toBe("editor");
    expect(JSON.stringify(await project())).toBe(before);
    // "No captions" then next: back in the editor with the same project, no new undo step.
    await openCaptions();
    await page.locator("[data-act=cap-what][data-what=none]").click();
    await page.locator("[data-act=journey-next]").click();
    await expect.poll(screen).toBe("editor");
    expect(JSON.stringify(await project())).toBe(before);
    expect(await history()).toBe(steps);
  });

  it("Next applies the starting look (D2) together with the captions: one undo step returns the project from before the step", async () => {
    const size = await lastLookDiffers(9);
    const before = JSON.stringify(await project());
    const steps = await history();
    await openCaptions();
    await expect.poll(() => page.locator(".s3 .cs-size .sc-in").first().inputValue()).toBe(String(size));
    await page.locator("[data-act=journey-next]").click();
    await expect.poll(screen).toBe("editor");
    const after = await project();
    expect(after.subtitles.style.fontSize).toBe(size);
    expect(after.subtitles.items.length).toBeGreaterThan(2);
    expect(await history()).toBe(steps + 1);
    await undo();
    await expect.poll(async () => JSON.stringify(await project())).toBe(before);
  });

  it("a style change in Captions brings the starting look with it, in one undo step", async () => {
    const size = await lastLookDiffers(11);
    const before = await project();
    await openCaptions();
    await expect.poll(() => page.locator(".s3 .cs-size .sc-in").first().inputValue()).toBe(String(size));
    await page.locator(".s3 [data-act=cap-upper]").click();
    await expect.poll(async () => (await project()).subtitles.style.uppercase).toBe(!before.subtitles.style.uppercase);
    expect((await project()).subtitles.style.fontSize).toBe(size);
    expect((await project()).subtitles.items).toEqual([]);
    await undo();
    await expect.poll(async () => JSON.stringify(await project())).toBe(JSON.stringify(before));
    // The look was used: the panel now shows the project's own look.
    await expect.poll(() => page.locator(".s3 .cs-size .sc-in").first().inputValue()).toBe(String(before.subtitles.style.fontSize));
  });

  it("Back goes to the text (the Cut tab) whatever cut level was used", async () => {
    for (const lv of ["manual", "standard"]) {
      await page.evaluate((lv) => (window.__tmc().journey.level = lv as "manual"), lv);
      await openCaptions();
      await page.locator("[data-act=journey-back]").click();
      await expect.poll(screen).toBe("editor");
      await expect.poll(() => page.locator("[data-act=text-tab][data-tab=cut]").getAttribute("aria-checked")).toBe("true");
    }
    await page.evaluate(() => (window.__tmc().journey.level = "manual"));
  });

  it("Key words only (AI): the phrases show row by row with Cancel (the job is aborted); then one caption per key word, one undo", async () => {
    await openCaptions();
    // Each opening starts on Everything; pick key words.
    await page.locator("[data-act=cap-what][data-what=keywords]").click();
    const before = await project();
    const ws = await words();
    // The request carries the revision of the script (6.4), read after the edits were saved.
    const bodies: { revision?: string }[] = [];
    page.on("request", (r) => {
      if (r.method() === "POST" && r.url().endsWith("/api/text-ai/keywords")) bodies.push(r.postDataJSON() as { revision?: string });
    });
    // 1) Cancel while the AI reads.
    aborted = 0;
    await page.locator("[data-act=journey-next]").click();
    await page.locator(".s3-rows .s3-row.ab-row-busy").first().waitFor();
    await expect.poll(() => bodies.length).toBe(1);
    expect(bodies[0].revision).toBe(await page.evaluate(async () => ((await (await fetch("/api/text-ai/revision")).json()) as { revision: string }).revision));
    if (shotDir) await page.screenshot({ path: path.join(shotDir, "s3-keywords.png") });
    const rows = await page.locator(".s3-rows .s3-row").count();
    expect(rows).toBeGreaterThan(2);
    expect(await page.locator(".s3-rows .s3-row.ab-row-busy").count()).toBe(rows);
    expect(await page.locator(".s3-busy .ab-rows .ab-line-text").textContent()).toBe(`${t("textCaptions.kwLooking")} ${t("aiBusy.of", { done: "0", total: String(rows) })}`);
    expect(await page.locator("[data-act=journey-next]").isDisabled()).toBe(true);
    expect(await page.locator("[data-act=journey-next] .tm-next-what").textContent()).toBe(t("textShell.opensByItself"));
    await expect.poll(() => release !== null).toBe(true);
    await page.locator(".s3-busy [data-act=busy-cancel]").click();
    await expect.poll(() => aborted).toBe(1);
    await page.locator(".s3 .csp").waitFor();
    expect(await page.locator(".s3-rows").isHidden()).toBe(true);
    expect(JSON.stringify(await project())).toBe(JSON.stringify(before));
    // 2) Again, and the AI answers.
    kwWords = [ws[1].i, ws[4].i, ws[10].i, ws[15].i];
    await page.locator("[data-act=journey-next]").click();
    await page.locator(".s3-rows .s3-row.ab-row-busy").first().waitFor();
    await expect.poll(() => release !== null).toBe(true);
    release!();
    await expect.poll(screen).toBe("editor");
    const after = await project();
    expect(after.clips).toEqual(before.clips);
    expect(after.subtitles.style.lines).toBe("word");
    const items = after.subtitles.items;
    expect(items.map((it) => it.text)).toEqual(["pessoal", "falar", "fácil", "vem"]);
    for (const [n, it] of items.entries()) {
      const k = ws[[1, 4, 10, 15][n]];
      expect(it.clip).toBe(k.clipId);
      expect(it.words).toHaveLength(1);
      expect(it.start).toBeCloseTo(k.start, 5);
      expect(it.end - it.start).toBeGreaterThanOrEqual(0.6 - 1e-6);
    }
    await undo();
    await expect.poll(async () => JSON.stringify(await project())).toBe(JSON.stringify(before));
    expect(errors).toEqual([]);
  });

  it("Key words: an answer about a text that changed while the AI read it is refused (the reason and Try again); nothing is applied", async () => {
    await openCaptions();
    await page.locator("[data-act=cap-what][data-what=keywords]").click();
    const before = await project();
    const ws = await words();
    kwWords = [ws[1].i, ws[4].i];
    await page.locator("[data-act=journey-next]").click();
    await page.locator(".s3-rows .s3-row.ab-row-busy").first().waitFor();
    await expect.poll(() => release !== null).toBe(true);
    // An edit while it reads: the last word of the second file goes.
    await applyProject({ ...before, clips: before.clips.map((c) => (c.id === "c2" ? { ...c, out: 3 } : c)) });
    release!();
    await expect.poll(() => page.locator(".s3-busy").textContent()).toContain(t("textAi.stale"));
    expect(await page.locator(".s3-busy [data-act=busy-retry]").count()).toBe(1);
    expect(await screen()).toBe("captions");
    expect((await project()).subtitles.items).toEqual([]);
    // The way forward without the AI: Everything.
    await page.locator(".s3-busy [data-act=capl-full]").click();
    expect(await page.locator("[data-act=cap-what][data-what=all]").getAttribute("aria-checked")).toBe("true");
    await undo();
    await expect.poll(async () => JSON.stringify(await project())).toBe(JSON.stringify(before));
  });
});

describe("E2 the Captions tab (CaptionLines)", () => {
  const row = (i: number) => page.locator(`#capl-host .capl-row[data-index="${i}"]`);
  // Visible ones only: the editor's own Captions tab (the final review, opened above) stays mounted, hidden.
  const btn = (act: string) => page.locator(`[data-act=${act}]:visible`);

  beforeAll(async () => {
    // The tab's module bundled on its own, mounted by a screen of the running shell (as the editor will mount it).
    const { build } = await import("esbuild");
    const ROOT = path.resolve(import.meta.dirname, "..");
    const out = await build({
      stdin: {
        contents: `import { CaptionLines, captionDraft, fullCaptions, keywordCaptions, mediaSources, longCaptions } from "./web/src/ui/caption-lines.ts";
import { captionStylePanel } from "./web/src/ui/caption-style.ts";
import { setCaptionDefaults } from "./web/src/caption-defaults.ts";
import { builtinCaptionStyles, captionMaxChars } from "./src/core/captions.ts";
import { setLocale } from "./src/i18n/index.ts";
window.__capl = { CaptionLines, captionDraft, fullCaptions, keywordCaptions, mediaSources, longCaptions, setCaptionDefaults, captionMaxChars, captionStylePanel, builtinCaptionStyles, setLocale };`,
        resolveDir: ROOT,
        loader: "ts",
      },
      bundle: true,
      write: false,
      format: "iife",
      platform: "browser",
      target: "es2022",
      outdir: path.join(dir, "bundle"),
      logLevel: "silent",
    });
    for (const f of out.outputFiles) if (!f.path.endsWith(".css")) await page.addScriptTag({ content: f.text });
    // The tab starts from the default style as the last look (D2): no write of an earlier test's look is still on its way.
    await lastLookSettled();
    const def = await defaultLook();
    expect(def).not.toBeNull();
    expect(await lastLook()).toEqual(def);
    await page.evaluate(async (def) => {
      const w = window as unknown as Record<string, unknown> & { __capl: Record<string, (...a: unknown[]) => unknown> & { CaptionLines: new (...a: unknown[]) => { toolbar(): HTMLElement; show(at?: unknown): void; hide(): void } } };
      // The settings as they are, with the default style as the last look: a write of the app's that
      // lands after the check above (an earlier test's bigger font: one word per caption) cannot reach the tab.
      w.__capl.setCaptionDefaults({ ...(await (await fetch("/api/settings")).json()), captionStyleLast: def });
      window.__tmc().register({
        id: "capl-test",
        mount(host: HTMLElement, ctx: unknown) {
          host.id = "capl-host";
          Object.assign(host.style, { display: "flex", flexDirection: "column", height: "100%" });
          const lines = new w.__capl.CaptionLines(host, window.chrisCut.store, ctx);
          host.prepend(lines.toolbar());
          lines.show();
          w.__lines = lines;
          return () => lines.hide();
        },
      });
    }, def);
    await page.evaluate(() => window.__tmc().go("capl-test"));
    await page.locator("#capl-host .capl-bar").waitFor();
  });

  it("with no captions: 'Create captions' makes them for every speech clip (one undo step)", async () => {
    expect((await project()).subtitles.items).toEqual([]);
    await btn("capl-make").click();
    await expect.poll(async () => (await project()).subtitles.items.length).toBeGreaterThan(2);
    const made = await project();
    expect(new Set(made.subtitles.items.map((it) => it.clip))).toEqual(new Set(["c1", "c2"]));
    // In the default look: several words per caption (the tests below type, split and join in them).
    expect(made.subtitles.items[0].words!.length).toBeGreaterThanOrEqual(2);
    expect(made.subtitles.items.flatMap((it) => it.words!.map((w) => w.text))).toEqual([...FALA, ...OUTRA]);
  });

  it("lists one row per caption as it will appear: time and text, in time order; the line row's buttons", async () => {
    const p = await project();
    const items = p.subtitles.items;
    expect(await page.locator("#capl-host .capl-row").count()).toBe(items.length);
    const shown = await page.locator("#capl-host .capl-row").evaluateAll((els) => els.map((e) => [e.querySelector(".capl-time")!.textContent, e.querySelector(".capl-text")!.textContent]));
    expect(shown.map((s) => s[1])).toEqual(items.map((it) => it.text));
    const first = items[0].start;
    expect(shown[0][0]).toBe(`0:0${Math.floor(first)}.${Math.floor((first * 10) % 10)}`);
    for (const act of ["capl-split", "capl-join", "capl-keywords", "capl-translate"]) expect(await btn(act).count(), act).toBe(1);
    if (shotDir) await page.screenshot({ path: path.join(shotDir, "e2-captions.png") });
    expect(await page.locator("#capl-host .capl-bar-label").textContent()).toBe(t("textCaptions.line"));
    expect(await btn("capl-split").textContent()).toBe(`${t("textCaptions.split")}Enter`);
    expect(await btn("capl-join").textContent()).toBe(`${t("textCaptions.join")}Backspace`);
  });

  it("a row is the selected caption: the preview frames it with its handles; a caption picked elsewhere selects its row", async () => {
    await row(1).locator(".capl-time").click();
    await expect.poll(() => row(1).evaluate((e) => e.classList.contains("on"))).toBe(true);
    await expect.poll(() => page.evaluate(() => (window.chrisCut.store as unknown as { selection: unknown }).selection)).toEqual({ kind: "subtitle", index: 1 });
    await expect.poll(() => page.locator(".sub-box").isVisible()).toBe(true);
    // Picked on the preview or the timeline: its row is the selected one.
    await page.evaluate(() => window.chrisCut.store.select({ kind: "subtitle", index: 2 }));
    await expect.poll(() => row(2).evaluate((e) => e.classList.contains("on"))).toBe(true);
    expect(await page.locator("#capl-host .capl-row.on").count()).toBe(1);
  });

  it("S3's preview draft is made once per project, look and text, and is always a project of its own (so its caption is framed)", async () => {
    const r = await page.evaluate(() => {
      type P = typeof window.chrisCut.store.project;
      const c = (window as unknown as { __capl: { captionDraft(p: P, look: object, s: unknown, d: unknown): P; mediaSources(s: unknown): unknown } }).__capl;
      const store = window.chrisCut.store;
      const doc = window.__tmc().doc();
      const real = store.project;
      // A new map of the media each time, as S3 makes it.
      const a = c.captionDraft(real, {}, c.mediaSources(store), doc);
      const b = c.captionDraft(real, {}, c.mediaSources(store), doc);
      const none = { ...real, subtitles: { ...real.subtitles, items: [] } };
      const d1 = c.captionDraft(none, { fontSize: 20 }, c.mediaSources(store), doc);
      const d2 = c.captionDraft(none, { fontSize: 20 }, c.mediaSources(store), doc);
      const d3 = c.captionDraft(none, { fontSize: 21 }, c.mediaSources(store), doc);
      return {
        own: a !== real && JSON.stringify(a) === JSON.stringify(real),
        same: a === b,
        made: d1.subtitles.items.length > 0,
        memo: d1 === d2,
        look: d3 !== d1 && d3.subtitles.style.fontSize === 21,
      };
    });
    expect(r).toEqual({ own: true, same: true, made: true, memo: true, look: true });
  });

  it("key-word captions get ids as nextId gives them, unique, for every key word", async () => {
    const ids = await page.evaluate(() => {
      type P = typeof window.chrisCut.store.project;
      const c = (window as unknown as { __capl: { keywordCaptions(p: P, s: unknown, d: unknown, w: number[]): P; mediaSources(s: unknown): unknown } }).__capl;
      const store = window.chrisCut.store;
      const doc = window.__tmc().doc();
      const p = { ...store.project, subtitles: { ...store.project.subtitles, items: [{ id: "s2", start: 100, end: 101, text: "loose" }] } };
      const all = doc.tokens.map((k, i) => (k.kind === "word" && !k.cut ? i : -1)).filter((i) => i >= 0);
      return { ids: c.keywordCaptions(p, c.mediaSources(store), doc, all).subtitles.items.map((it) => it.id), n: all.length };
    });
    // "s2" is taken: the key words take s1, s3, s4…
    const want = ["s2", "s1", ...Array.from({ length: ids.n - 1 }, (_, i) => `s${i + 3}`)];
    expect([...ids.ids].sort()).toEqual([...want].sort());
  });

  it("typing fixes the text (correctWords) and never changes a clip; ↓ moves to the next row", async () => {
    const before = await project();
    await row(0).locator(".capl-w[data-w='0']").click();
    await expect.poll(() => row(0).evaluate((e) => e.classList.contains("on"))).toBe(true);
    // Select the first word and type over it.
    await page.evaluate(() => {
      const span = document.querySelector('#capl-host .capl-row[data-index="0"] .capl-w[data-w="0"]')!;
      const r = document.createRange();
      r.selectNodeContents(span);
      getSelection()!.removeAllRanges();
      getSelection()!.addRange(r);
    });
    await page.keyboard.type("Oi");
    await page.keyboard.press("ArrowDown");
    await expect.poll(async () => (await project()).subtitles.items[0].words![0].text).toBe("Oi");
    const after = await project();
    expect(after.clips).toEqual(before.clips);
    expect(after.subtitles.items.map((it) => [it.start, it.end, it.clip])).toEqual(before.subtitles.items.map((it) => [it.start, it.end, it.clip]));
    expect(after.assets.find((a) => a.id === "fala")!.transcriptEdits?.text).toEqual({ "0": "Oi" });
    // The caption's text is its words, in the same edit.
    expect(after.subtitles.items[0].text).toBe(after.subtitles.items[0].words!.map((w) => w.text).join(" "));
    expect(after.subtitles.items[0].text.startsWith("Oi ")).toBe(true);
    // The next row is selected; the corrected word has the dotted underline.
    await expect.poll(() => row(1).evaluate((e) => e.classList.contains("on"))).toBe(true);
    expect(await row(0).locator(".capl-w.capl-fixed").textContent()).toBe("Oi");
    await undo();
    await expect.poll(async () => (await project()).subtitles.items[0].words![0].text).toBe(FALA[0]);
  });

  it("Enter splits the line at the cursor; Backspace at the start joins it back", async () => {
    const before = await project();
    const n = before.subtitles.items.length;
    const i = before.subtitles.items.findIndex((it) => (it.words?.length ?? 0) >= 3);
    expect(i).toBeGreaterThanOrEqual(0);
    const at = before.subtitles.items[i].words![2];
    await row(i).locator(".capl-w[data-w='2']").click();
    await page.evaluate((idx) => {
      const span = document.querySelector(`#capl-host .capl-row[data-index="${idx}"] .capl-w[data-w="2"]`)!;
      const r = document.createRange();
      r.setStart(span.firstChild!, 0);
      r.collapse(true);
      getSelection()!.removeAllRanges();
      getSelection()!.addRange(r);
    }, i);
    await page.keyboard.press("Enter");
    await expect.poll(async () => (await project()).subtitles.items.length).toBe(n + 1);
    const split = await project();
    expect(split.clips).toEqual(before.clips);
    const piece = split.subtitles.items.find((it) => Math.abs(it.start - at.start) < 1e-6)!;
    expect(piece.words![0].text).toBe(at.text);
    expect(split.subtitles.items[i].words).toHaveLength(2);
    const asset = before.subtitles.items[i].clip === "c1" ? "fala" : "outra";
    expect(split.assets.find((a) => a.id === asset)!.transcriptEdits?.breaks?.length).toBe(1);
    // The cursor is at the start of the new line: Backspace joins it with the one before.
    const pi = split.subtitles.items.indexOf(piece);
    await expect.poll(() => row(pi).evaluate((e) => e.classList.contains("on"))).toBe(true);
    await page.keyboard.press("Backspace");
    await expect.poll(async () => (await project()).subtitles.items.length).toBe(n);
    const joined = await project();
    expect(joined.subtitles.items[i].text).toBe(before.subtitles.items[i].text);
    expect(joined.assets.find((a) => a.id === asset)!.transcriptEdits).toBeUndefined();
    expect(joined.clips).toEqual(before.clips);
  });

  it("a long line is longer than the style allows: one line holds captionMaxChars, two lines twice that, word by word one word", async () => {
    const long = await page.evaluate(() => {
      type P = typeof window.chrisCut.store.project;
      const c = (window as unknown as { __capl: { longCaptions(p: P): number[]; captionMaxChars(p: P): number } }).__capl;
      const p = window.chrisCut.store.project;
      const max = c.captionMaxChars(p);
      const x = (n: number) => "x".repeat(n);
      // fits one line · one line and a bit · two lines and a bit · one word longer than a line
      const texts = [x(max), `${x(max)} xx`, `${x(max)} ${x(max)} xx`, x(max + 1)];
      const as = (lines: "one" | "two" | "word") =>
        c.longCaptions({ ...p, subtitles: { ...p.subtitles, style: { ...p.subtitles.style, lines }, items: texts.map((text, i) => ({ start: i, end: i + 1, text })) } });
      return { one: as("one"), two: as("two"), word: as("word") };
    });
    expect(long).toEqual({ one: [1, 2, 3], two: [2], word: [3] });
  });

  it("'Next long line · N' finds exactly the captions over the style's limit; hidden when there are none", async () => {
    expect(await btn("capl-long").isHidden()).toBe(true);
    // A bigger font: fewer characters fit on a line (the first size that makes some captions long, not all).
    const p = await project();
    const size = await page.evaluate((proj) => {
      const lc = (window as unknown as { __capl: { longCaptions(p: unknown): number[] } }).__capl.longCaptions;
      for (let fs = 12; fs < 60; fs++) {
        const n = lc({ ...proj, subtitles: { ...proj.subtitles, style: { ...proj.subtitles.style, fontSize: fs } } }).length;
        if (n > 0 && n < proj.subtitles.items.length) return fs;
      }
      return 0;
    }, p);
    expect(size).toBeGreaterThan(0);
    // A bigger font splits the captions again (reflow): long captions come from joining or typing.
    // The split is held back here so the size alone makes some long.
    await page.evaluate(() => {
      const st = window.chrisCut.store as unknown as { reflow: unknown; __reflow?: unknown };
      st.__reflow = st.reflow;
      st.reflow = null;
    });
    await applyProject({ ...p, subtitles: { ...p.subtitles, style: { ...p.subtitles.style, fontSize: size } } });
    await page.evaluate(() => {
      const st = window.chrisCut.store as unknown as { reflow: unknown; __reflow?: unknown };
      st.reflow = st.__reflow;
    });
    const long = (await page.evaluate(() => (window as unknown as { __capl: { longCaptions(p: unknown): number[] } }).__capl.longCaptions(window.chrisCut.store.project))) as number[];
    expect(long.length).toBeGreaterThan(0);
    expect(long.length).toBeLessThan((await project()).subtitles.items.length);
    await expect.poll(() => btn("capl-long").textContent()).toBe(t("textCaptions.nextLong", { n: long.length }));
    expect(await page.locator("#capl-host .capl-row .capl-long").count()).toBe(long.length);
    const visited = new Set<number>();
    for (let k = 0; k < long.length; k++) {
      await btn("capl-long").click();
      const on = Number(await page.locator("#capl-host .capl-row.on").getAttribute("data-index"));
      visited.add(on);
    }
    expect([...visited].sort((a, b) => a - b)).toEqual([...long].sort((a, b) => a - b));
    await undo();
    await expect.poll(() => btn("capl-long").isHidden()).toBe(true);
  });

  it("Key words only (AI): row by row over the list, one undo step; pressed again it offers 'Back to full captions'", async () => {
    const before = await project();
    const ws = await words();
    kwWords = [ws[0].i, ws[8].i, ws[17].i];
    await btn("capl-keywords").click();
    await page.locator("#capl-host .capl-row.ab-row-busy").first().waitFor();
    expect(await page.locator("#capl-host .capl-row.ab-row-busy").count()).toBe(before.subtitles.items.length);
    expect(await page.locator("#capl-host .capl-busy .ab-line-text").textContent()).toContain(t("aiBusy.of", { done: "0", total: String(before.subtitles.items.length) }));
    await expect.poll(() => release !== null).toBe(true);
    release!();
    await expect.poll(async () => (await project()).subtitles.items.map((it) => it.text)).toEqual(["Olá", "muito", "ordem"]);
    const kw = await project();
    expect(kw.clips).toEqual(before.clips);
    expect(kw.subtitles.style.lines).toBe("word");
    expect(await btn("capl-keywords").getAttribute("aria-pressed")).toBe("true");
    expect(await page.locator("#capl-host .capl-row").count()).toBe(3);
    // One undo step.
    await undo();
    await expect.poll(async () => JSON.stringify((await project()).subtitles)).toBe(JSON.stringify(before.subtitles));
    await page.evaluate(() => window.chrisCut.store.redo());
    await expect.poll(() => btn("capl-keywords").getAttribute("aria-pressed")).toBe("true");
    // Back to full captions, with the lines from before.
    await btn("capl-keywords").click();
    await btn("capl-full").click();
    await expect.poll(async () => (await project()).subtitles.items.length).toBe(before.subtitles.items.length);
    const full = await project();
    expect(full.subtitles.style.lines).toBe(before.subtitles.style.lines);
    expect(full.subtitles.items.map((it) => [it.text, it.start, it.clip])).toEqual(before.subtitles.items.map((it) => [it.text, it.start, it.clip]));
    expect(await btn("capl-keywords").getAttribute("aria-pressed")).toBe("false");
  });

  it("Translate: every caption in the chosen language (one undo step); key words and full captions follow it; Original brings the text back", async () => {
    const before = await project();
    expect(before.subtitles.language).toBeUndefined();
    expect(await btn("capl-translate").textContent()).toBe(t("textCaptions.translate"));
    await btn("capl-translate").click();
    // The speech is Portuguese: it is the original, not offered as a translation.
    expect(await page.locator("[data-act=capl-lang][data-lang=pt-BR]").count()).toBe(0);
    expect(await page.locator("[data-act=capl-lang][data-lang='']").getAttribute("aria-checked")).toBe("true");
    expect(await page.locator("[data-act=capl-lang][data-lang='']").textContent()).toBe(t("textCaptions.original", { language: "Portuguese" }));
    translatePrompts = [];
    await page.locator("[data-act=capl-lang][data-lang=en]").click();
    await expect.poll(async () => (await project()).subtitles.language).toBe("en");
    const tr = await project();
    expect(tr.clips).toEqual(before.clips);
    expect(tr.subtitles.items.map((it) => it.text)).toEqual(before.subtitles.items.map((it) => `EN ${it.text}`));
    tr.subtitles.items.forEach((it, i) => {
      const was = before.subtitles.items[i];
      expect([it.start, it.end, it.clip]).toEqual([was.start, was.end, was.clip]);
      // Words of its own, timed over the time the original words were said: the highlight follows them.
      expect(it.words!.map((w) => w.text).join(" ")).toBe(it.text);
      expect(it.words![0].start).toBeCloseTo(was.words![0].start, 5);
      expect(it.words!.at(-1)!.end).toBeCloseTo(was.words!.at(-1)!.end, 5);
    });
    expect(translatePrompts).toHaveLength(1);
    expect(translatePrompts[0]).toContain("Target language: English (en).");
    // The rows show the translation, to read and fix; the button says the language.
    await expect.poll(() => row(0).locator(".capl-text").textContent()).toBe(tr.subtitles.items[0].text);
    expect(await row(0).locator(".capl-w[data-k]").count()).toBe(0);
    expect(await btn("capl-translate").textContent()).toBe("English");
    expect(await btn("capl-translate").getAttribute("aria-pressed")).toBe("true");
    // One undo step.
    await undo();
    await expect.poll(async () => JSON.stringify((await project()).subtitles)).toBe(JSON.stringify(before.subtitles));
    await page.evaluate(() => window.chrisCut.store.redo());
    await expect.poll(async () => (await project()).subtitles.language).toBe("en");

    // Key words while translated: the key words in English, each sent with the sentence it was said in.
    const ws = await words();
    kwWords = [ws[0].i, ws[8].i, ws[17].i];
    translatePrompts = [];
    await btn("capl-keywords").click();
    await expect.poll(() => release !== null).toBe(true);
    release!();
    await expect.poll(async () => (await project()).subtitles.items.map((it) => it.text)).toEqual(["EN Olá", "EN muito", "EN ordem"]);
    const kw = await project();
    expect(kw.subtitles.language).toBe("en");
    expect(kw.subtitles.style.lines).toBe("word");
    expect(kw.subtitles.items.map((it) => it.words)).toEqual(kw.subtitles.items.map((it) => [{ text: it.text, start: it.words![0].start, end: it.words![0].end }]));
    expect(translatePrompts[0]).toContain("0: Olá  «in: Olá pessoal, hoje vamos falar de edição.");
    await expect.poll(() => btn("capl-keywords").getAttribute("aria-pressed")).toBe("true");
    // Back to full captions: in English again.
    await btn("capl-keywords").click();
    await btn("capl-full").click();
    await expect.poll(async () => (await project()).subtitles.items.length).toBe(before.subtitles.items.length);
    expect((await project()).subtitles.items.map((it) => it.text)).toEqual(before.subtitles.items.map((it) => `EN ${it.text}`));

    // Original: the captions made again from the text, in Portuguese.
    await btn("capl-translate").click();
    await page.locator("[data-act=capl-lang][data-lang='']").click();
    await expect.poll(async () => (await project()).subtitles.language).toBeUndefined();
    expect((await project()).subtitles.items.map((it) => [it.text, it.start, it.clip])).toEqual(before.subtitles.items.map((it) => [it.text, it.start, it.clip]));
    expect(await btn("capl-translate").textContent()).toBe(t("textCaptions.translate"));
  });

  it("'Style and animation' shows the S3 panel with 'Back to the captions' in place of the list", async () => {
    await page.evaluate(() => (window as unknown as { __lines: { showStyle(): void } }).__lines.showStyle());
    await page.locator("#capl-host .capl-page .csp").waitFor();
    expect(await page.locator("#capl-host .capl-list").isHidden()).toBe(true);
    expect(await btn("capl-back").textContent()).toBe(t("textCaptions.backToCaptions"));
    await btn("capl-back").click();
    expect(await page.locator("#capl-host .capl-list").isVisible()).toBe(true);
    expect(await page.locator("#capl-host .capl-page").isHidden()).toBe(true);
    expect(errors).toEqual([]);
  });

  it("the style panel cuts no label in any language: style names, the default badge, the meta lines and the animation names wrap (4.3)", async () => {
    expect(s3PanelWidth).toBeGreaterThan(200);
    const cut = await page.evaluate(async (width) => {
      type Panel = (st: unknown, change: () => void, o: { frame: { width: number; height: number }; message: () => void }) => HTMLElement;
      const c = (window as unknown as {
        __capl: { setLocale(l: string): void; setCaptionDefaults(v: unknown): void; builtinCaptionStyles(): { id: string; name: string; style: unknown }[]; captionStylePanel: Panel };
      }).__capl;
      const host = document.querySelector<HTMLElement>("#capl-host")!;
      const out: string[] = [];
      for (const l of ["en-US", "pt-BR", "es", "zh-CN"]) {
        c.setLocale(l);
        // The built-in styles named in that language ("My style" the default one).
        c.setCaptionDefaults({ captionStyles: c.builtinCaptionStyles().map((x) => ({ id: x.id, name: x.name, style: x.style })), captionStyleDefault: "mine" });
        const box = document.createElement("div");
        box.style.width = `${width}px`;
        host.append(box);
        box.append(c.captionStylePanel(window.chrisCut.store.project.subtitles.style, () => {}, { frame: { width: 180, height: 320 }, message: () => {} }));
        const labels = [...box.querySelectorAll<HTMLElement>(".csp-sname-t, .csp-badge, .csp-meta, .cs-anim-name")];
        if (labels.length < 10) out.push(`${l}: only ${labels.length} labels`);
        for (const el of labels) {
          const card = el.closest(".csp-style, .cs-anim-card, .cs-line-card")!;
          const r = el.getBoundingClientRect();
          const cr = card.getBoundingClientRect();
          if (el.scrollWidth > el.clientWidth + 1 || r.right > cr.right + 0.5 || r.left < cr.left - 0.5) out.push(`${l}: ${el.textContent}`);
        }
        box.remove();
      }
      c.setLocale("en-US");
      c.setCaptionDefaults(await (await fetch("/api/settings")).json());
      return out;
    }, s3PanelWidth);
    expect(cut).toEqual([]);
    expect(errors).toEqual([]);
  });
});

describe("The editor's Captions tab opened from elsewhere, and S3 alone (P13c)", () => {
  const capRow = (i: number) => page.locator(`.te-captions .capl-row[data-index="${i}"]`);
  /** The editor's tab on show: "cut" (the text) or "captions". */
  const tabNow = () => page.locator("[data-act=text-tab][aria-checked=true]").getAttribute("data-tab");
  const content = async () => JSON.stringify({ ...(await project()), editor: undefined });

  it("go('editor', { tab: 'captions', caption: 2 }) shows the Captions tab on the third caption", async () => {
    expect((await project()).subtitles.items.length).toBeGreaterThan(2);
    await page.evaluate(() => window.__tmc().go("editor", { tab: "captions", caption: 2 }));
    await expect.poll(screen).toBe("editor");
    await expect.poll(tabNow).toBe("captions");
    await expect.poll(() => page.locator(".te-captions").isVisible()).toBe(true);
    await expect.poll(() => capRow(2).evaluate((e) => e.classList.contains("on"))).toBe(true);
    expect(await page.locator(".te-captions .capl-row.on").count()).toBe(1);
  });

  it("keys typed in a caption go to the caption, never to the hidden text (no clip changes)", async () => {
    const clips = JSON.stringify((await project()).clips);
    await capRow(1).locator(".capl-w").first().click();
    await page.keyboard.press("Control+a");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("Shift+ArrowLeft");
    await page.keyboard.press("Delete");
    await page.keyboard.press("Control+z");
    expect(JSON.stringify((await project()).clips)).toBe(clips);
    expect(await tabNow()).toBe("captions");
    await page.keyboard.press("Escape");
  });

  it("the look opened from the Captions tab (back: captions) shows it alone (nothing to choose); its next returns to the tab; nothing changes", async () => {
    await page.evaluate(() => window.__tmc().go("editor", { tab: "captions" }));
    await expect.poll(tabNow).toBe("captions");
    expect(await page.locator("[data-act=journey-back]").count()).toBe(0);
    const before = await content();
    const depth = await history();
    await page.evaluate(() => window.__tmc().go("captions", { alone: true, back: "captions" }));
    await expect.poll(screen).toBe("captions");
    await page.locator(".tm-screen-captions .s3 .csp").waitFor();
    expect(await page.locator(".tm-steps").count()).toBe(0);
    expect(await page.locator("[data-act=journey-back]").textContent()).toContain(t("textCaptions.backToCaptions"));
    expect(await page.locator("[data-act=cap-what]").first().isVisible()).toBe(false);
    expect(await page.locator("[data-act=journey-secondary]").count()).toBe(0);
    expect(await page.locator("[data-act=journey-next] .tm-next-step").textContent()).toBe(t("textCaptions.editor"));
    await page.locator("[data-act=journey-next]").click();
    await expect.poll(screen).toBe("editor");
    await expect.poll(tabNow).toBe("captions");
    expect(await content()).toBe(before);
    expect(await history()).toBe(depth);
  });

  it("opened alone from More actions, S3's Back reads 'Back to the text' and leads to the editor", async () => {
    await page.evaluate(() => window.__tmc().go("captions", { alone: true }));
    await expect.poll(screen).toBe("captions");
    await page.locator(".tm-screen-captions .s3 .csp").waitFor();
    expect(await page.locator(".tm-steps").count()).toBe(0);
    expect(await page.locator("[data-act=journey-back]").textContent()).toBe(t("textMore.back"));
    await page.locator("[data-act=journey-next]").click();
    await expect.poll(screen).toBe("editor");
    await expect.poll(tabNow).toBe("cut");
    expect(errors).toEqual([]);
  });

  it("S3 over captions that exist frames the caption on screen with its handles, with no click (S3.4); nothing changes", async () => {
    const before = await content();
    await page.evaluate(() => window.chrisCut.store.select(null));
    await page.evaluate(() => window.__tmc().go("captions", { alone: true }));
    await page.locator(".tm-screen-captions .s3 .csp").waitFor();
    const it1 = (await project()).subtitles.items[1];
    await page.evaluate((t) => window.chrisCut.seek(t), it1.start + 0.05);
    await expect.poll(() => page.locator(".sub-box").isVisible()).toBe(true);
    expect(await page.evaluate(() => (window.chrisCut.store as unknown as { selection: unknown }).selection)).toBeNull();
    await page.locator("[data-act=journey-back]").click();
    await expect.poll(screen).toBe("editor");
    expect(await content()).toBe(before);
    expect(errors).toEqual([]);
  });

  it("two lines, or a smaller font, fit more words in a caption: the captions are split again from the text, in the same undo step", async () => {
    await page.evaluate(() => window.__tmc().go("captions", { alone: true }));
    await page.locator(".tm-screen-captions .s3 .csp").waitFor();
    const before = await project();
    expect(before.subtitles.style.lines).toBe("one");
    const steps = await history();
    const words = (p: Project) => p.subtitles.items.flatMap((it) => (it.words ?? []).map((w) => `${w.text}@${w.start}`));
    await page.locator('.cs-line-card[data-lines="two"]').click();
    await expect.poll(async () => (await project()).subtitles.style.lines).toBe("two");
    const two = await project();
    expect(two.subtitles.items.length).toBeLessThan(before.subtitles.items.length);
    // The same words at the same times, fewer captions.
    expect(words(two)).toEqual(words(before));
    expect(await history()).toBe(steps + 1);
    await undo();
    await expect.poll(async () => (await project()).subtitles.items).toEqual(before.subtitles.items);
    await page.locator("[data-act=journey-back]").click();
    await expect.poll(screen).toBe("editor");
  });

  it("a caption row clicked shows the caption whole in the preview (not its empty first frame)", async () => {
    await page.evaluate(() => window.__tmc().go("editor", { tab: "captions" }));
    await capRow(0).click();
    await capRow(1).click();
    const it1 = (await project()).subtitles.items[1];
    const at = await page.evaluate(() => window.chrisCut.state().time as number);
    expect(at).toBeGreaterThan(it1.words![it1.words!.length - 1].start);
    expect(at).toBeLessThan(it1.end);
  });

  it("back on the timeline the captions show at once (the composition moved with the preview loads again)", async () => {
    await closeTextMode(page);
    const it1 = (await project()).subtitles.items[1];
    await page.evaluate((t) => window.chrisCut.seek(t), (it1.start + it1.end) / 2);
    // The composition's phrase on screen has its words drawn (the editor's own phrases are see-through).
    const shown = () =>
      page.evaluate(() => {
        const doc = document.querySelector<HTMLIFrameElement>("#viewer .captions-frame, .captions-frame")?.contentDocument;
        const ws = [...(doc?.querySelectorAll<HTMLElement>(".w") ?? [])];
        return ws.some((w) => {
          const r = w.getBoundingClientRect();
          let o = 1;
          for (let n: HTMLElement | null = w; n; n = n.parentElement) {
            const cs = getComputedStyle(n);
            if (cs.visibility === "hidden" || cs.display === "none") return false;
            o *= Number(cs.opacity);
          }
          return r.width > 0 && o > 0.5;
        });
      });
    await expect.poll(shown, { timeout: 10_000 }).toBe(true);
    await openTextMode(page);
    expect(errors).toEqual([]);
  });
});
