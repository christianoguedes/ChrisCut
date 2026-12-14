/**
 * The Captions step (S3) and the editor's Captions tab (E2) in the real interface
 * (docs/TEXT-JOURNEY.md S3, E2, 6.4): the caption style panel under "How to caption?",
 * the look starting from the last one used (D2), Next creating linked captions for
 * every speech clip in one undo, "No captions" creating none, key words row by row
 * (with Cancel) from a fake model, and the Captions tab: the list as captions appear,
 * typing that fixes the text without touching a clip, Enter / Backspace to split and
 * join, "Next long line", key words and back to full captions, and the translate
 * menu that only stores languages. The model is always a fake `agentQuery`.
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
import type { Project } from "../src/schema/project.js";
import type { AgentQuery } from "../src/server/chat.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import { UserSettings } from "../src/server/settings.js";
import { freshDir, openTextMode } from "./helpers.js";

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
const model: AgentQuery = (params) =>
  (async function* () {
    asked++;
    yield { type: "system", subtype: "init", session_id: "s" } as unknown as SDKMessage;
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

const project = () => page.evaluate(() => window.chrisCut.store.project) as Promise<Project>;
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
  page.on("dialog", (d) => void d.accept());
  await page.addInitScript(() => {
    localStorage.setItem("chrisCut.chatOpen", "0");
    window.__tmc = () => (window.chrisCut as unknown as { textMode: TextModeHook }).textMode;
  });
  await page.goto(srv.url);
  await page.waitForFunction(() => window.chrisCut?.state().clips > 0);
  await page.waitForFunction(() => document.getElementById("save")!.classList.contains("saved"), null, { timeout: 60_000 });
  await openTextMode(page);
  // Both files' transcripts are loaded by the shell.
  await page.waitForFunction(() => new Set(window.__tmc().doc().tokens.map((k) => k.clipId)).size === 2, null, { timeout: 20_000 });
}, 120_000);

afterAll(async () => {
  await browser?.close();
  await srv?.close();
});

async function openCaptions(): Promise<void> {
  await page.evaluate(() => window.__tmc().go("captions"));
  await page.locator(".tm-screen-captions .s3 .csp").waitFor();
}

describe("S3 Captions: what and how", () => {
  it("the style panel under 'How to caption?' with Everything chosen; the look starts from the default style (D2); the footer names the editor", async () => {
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
    // Step bar on step 3; the footer: Back, the secondary, and Next → Editor.
    expect(await page.locator(".tm-step.current").getAttribute("data-step")).toBe("3");
    expect(await page.locator(".tm-step.current").textContent()).toBe(`3${t("textShell.step3")}`);
    expect(await page.locator("[data-act=journey-back]").textContent()).toContain(t("textShell.back"));
    expect(await page.locator("[data-act=journey-secondary]").textContent()).toBe(t("textCaptions.createAndFinish"));
    expect(await page.locator("[data-act=journey-next] .tm-next-step").textContent()).toBe(t("textCaptions.editor"));
    expect(await page.locator("[data-act=journey-next] .tm-next-what").textContent()).toBe(`${t("textShell.nextStep")} · ${t("textCaptions.creates")}`);
    if (shotDir) await page.screenshot({ path: path.join(shotDir, "s3-captions.png") });
    // Chips of this step.
    expect(await page.locator("[data-act=assistant-chip]").allTextContents()).toEqual([t("textCaptions.chipReels"), t("textCaptions.chipAnimation"), t("textCaptions.chipNumbers")]);
    // "No captions": the rest is dimmed and the small line says so; Everything again undoes it.
    await page.locator("[data-act=cap-what][data-what=none]").click();
    expect(await page.locator(".s3-body").evaluate((e) => e.classList.contains("dim") && (e as HTMLElement).inert)).toBe(true);
    expect(await page.locator("[data-act=journey-next] .tm-next-what").textContent()).toBe(`${t("textShell.nextStep")} · ${t("textCaptions.noCaptions")}`);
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

  it("Next creates linked captions for every speech clip in one undo step, and goes to the editor", async () => {
    await openCaptions();
    const before = await project();
    expect(before.subtitles.items).toEqual([]);
    await page.locator("[data-act=journey-next]").click();
    await expect.poll(screen).toBe("editor");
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

  it("'No captions' creates none: the project is identical after Next", async () => {
    await openCaptions();
    await page.locator("[data-act=cap-what][data-what=none]").click();
    const before = JSON.stringify(await project());
    await page.locator("[data-act=journey-next]").click();
    await expect.poll(screen).toBe("editor");
    expect(JSON.stringify(await project())).toBe(before);
  });

  it("Back goes to Cuts when no level was used", async () => {
    await openCaptions();
    expect(await page.evaluate(() => window.__tmc().journey.level)).toBe("manual");
    await page.locator("[data-act=journey-back]").click();
    await expect.poll(screen).not.toBe("captions");
    expect(await page.evaluate(() => window.__tmc().journey.level)).toBe("manual");
  });

  it("Key words only (AI): the phrases show row by row with Cancel (the job is aborted); then one caption per key word, one undo", async () => {
    await openCaptions();
    // The choice of the journey is remembered: "No captions" from before; pick key words.
    await page.locator("[data-act=cap-what][data-what=keywords]").click();
    const before = await project();
    const ws = await words();
    // 1) Cancel while the AI reads.
    aborted = 0;
    await page.locator("[data-act=journey-next]").click();
    await page.locator(".s3-rows .s3-row.ab-row-busy").first().waitFor();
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
});

describe("E2 the Captions tab (CaptionLines)", () => {
  const row = (i: number) => page.locator(`#capl-host .capl-row[data-index="${i}"]`);
  const btn = (act: string) => page.locator(`[data-act=${act}]`);

  beforeAll(async () => {
    // The tab's module bundled on its own, mounted by a screen of the running shell (as the editor will mount it).
    const { build } = await import("esbuild");
    const ROOT = path.resolve(import.meta.dirname, "..");
    const out = await build({
      stdin: {
        contents: `import { CaptionLines, fullCaptions, mediaSources, longCaptions } from "./web/src/ui/caption-lines.ts";
import { setCaptionDefaults } from "./web/src/caption-defaults.ts";
window.__capl = { CaptionLines, fullCaptions, mediaSources, longCaptions, setCaptionDefaults };`,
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
    await page.evaluate(async () => {
      const w = window as unknown as Record<string, unknown> & { __capl: Record<string, (...a: unknown[]) => unknown> & { CaptionLines: new (...a: unknown[]) => { toolbar(): HTMLElement; show(at?: unknown): void; hide(): void } } };
      w.__capl.setCaptionDefaults(await (await fetch("/api/settings")).json());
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
    });
    await page.evaluate(() => window.__tmc().go("capl-test"));
    await page.locator("#capl-host .capl-bar").waitFor();
  });

  it("with no captions: 'Create captions' makes them for every speech clip (one undo step)", async () => {
    expect((await project()).subtitles.items).toEqual([]);
    await btn("capl-make").click();
    await expect.poll(async () => (await project()).subtitles.items.length).toBeGreaterThan(2);
    expect(new Set((await project()).subtitles.items.map((it) => it.clip))).toEqual(new Set(["c1", "c2"]));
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
    await applyProject({ ...p, subtitles: { ...p.subtitles, style: { ...p.subtitles.style, fontSize: size } } });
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

  it("the translate menu only stores languages for the export: the captions never change", async () => {
    const before = JSON.stringify((await project()).subtitles);
    expect(await btn("capl-translate").textContent()).toBe(t("textCaptions.translate", { languages: "English" }));
    await btn("capl-translate").click();
    // The speech is Portuguese: it is not offered.
    expect(await page.locator("[data-act=capl-lang][data-lang=pt-BR]").count()).toBe(0);
    await page.locator("[data-act=capl-lang][data-lang=es]").click();
    await page.locator("[data-act=capl-lang][data-lang=en]").click();
    expect(await page.locator("[data-act=capl-lang][data-lang=es]").getAttribute("aria-checked")).toBe("true");
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem("chrisCut.textPrefs")!).exportLanguages)).toEqual(["es", "en"]);
    await page.keyboard.press("Escape");
    expect(await btn("capl-translate").textContent()).toBe(t("textCaptions.translate", { languages: "Spanish, English" }));
    expect(JSON.stringify((await project()).subtitles)).toBe(before);
    await btn("capl-translate").click();
    await page.locator("[data-act=capl-lang][data-lang=es]").click();
    await page.keyboard.press("Escape");
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem("chrisCut.textPrefs")!).exportLanguages)).toEqual(["en"]);
    expect(JSON.stringify((await project()).subtitles)).toBe(before);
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
});
