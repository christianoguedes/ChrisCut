/**
 * Text mode's shell in the real interface (docs/TEXT-JOURNEY.md, 3.1 to 3.7 and E4):
 * the Timeline | Text switch, T, the green Finish button, the full-screen layout with
 * the preview and the assistant as side columns (1360 and 1100 px wide), a top bar
 * that fits at 1100 px in Timeline mode too, the
 * Timeline layout restored exactly on leaving, Render only in Timeline mode, the
 * shared undo history, the assistant column's collapse (remembered), Esc that does
 * not leave, the screen registry (an unregistered screen falls back to the editor),
 * and the step bar, footer and chips that screens drive through their context; the
 * preview of S3 (captions that are not in the project yet, 9.3 X10) and a save that
 * never writes a transient preview.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import sharp from "sharp";
import { runFfmpeg } from "../src/core/ffmpeg.js";
import { folderName } from "../src/core/folder-names.js";
import { CACHE_DIR } from "../src/core/proxy.js";
import type { Transcript } from "../src/core/transcript.js";
import { t } from "../src/i18n/index.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import { fakeAgent } from "./fake-agent.js";
import { closeTextMode, freshDir, openTextMode, thumbsLoaded } from "./helpers.js";

const TEXTS = ["Olá", "pessoal", "hoje", "vamos", "falar", "de", "edição", "é", "muito", "fácil"];
function transcript(assetId: string, texts: string[]): Transcript {
  return {
    assetId,
    language: "pt",
    duration: 10,
    model: "test",
    createdAt: "2026-01-01T00:00:00Z",
    words: texts.map((text, i) => ({ id: i, text, start: 0.5 + i * 0.5, end: 0.9 + i * 0.5, type: "word" as const })),
  };
}

/** The shell's automation hook (window.__tm()), as these tests use it. */
interface FakeCtx {
  setFooter(f: unknown): void;
  setChips(fixed: { title: string; prompt: string }[], step?: string, opts?: { selection?: boolean }): void;
  go(screen: string): void;
}
interface TextModeHook {
  isOpen: boolean;
  screen: string | null;
  go(screen: string, params?: Record<string, unknown>): void;
  register(m: { id: string; mount(host: HTMLElement, ctx: FakeCtx): () => void }): void;
  journey: { added: { cuts: number; captions: number; jumpZoom: boolean } };
}
declare global {
  interface Window {
    __tm: () => TextModeHook;
  }
}

let dir: string;
let srv: RunningServer;
let browser: Browser;
let page: Page;
const errors: string[] = [];
const shotDir = process.env.TEXT_SHOTS;

const visible = (sel: string) => page.locator(sel).first().isVisible();
const box = async (sel: string) => (await page.locator(sel).first().boundingBox())!;
/** Where the Timeline layout's parts are (to compare before entering and after leaving). */
/** Pixels whose colour differs by more than 24 (of 255) in some channel: re-rasterised edges differ by a few units. */
async function changedPixels(a: Buffer, b: Buffer): Promise<string> {
  const [ra, rb] = await Promise.all([a, b].map((x) => sharp(x).removeAlpha().raw().toBuffer({ resolveWithObject: true })));
  if (ra.info.width !== rb.info.width || ra.info.height !== rb.info.height) return `sizes differ: ${ra.info.width}x${ra.info.height}, ${rb.info.width}x${rb.info.height}`;
  let n = 0;
  const box = { left: Infinity, top: Infinity, right: -1, bottom: -1 };
  for (let i = 0; i < ra.data.length; i += 3) {
    if (Math.max(Math.abs(ra.data[i] - rb.data[i]), Math.abs(ra.data[i + 1] - rb.data[i + 1]), Math.abs(ra.data[i + 2] - rb.data[i + 2])) <= 24) continue;
    n++;
    const x = (i / 3) % ra.info.width;
    const y = Math.floor(i / 3 / ra.info.width);
    box.left = Math.min(box.left, x);
    box.right = Math.max(box.right, x);
    box.top = Math.min(box.top, y);
    box.bottom = Math.max(box.bottom, y);
  }
  // Where, so a failure says what part of the screen changed.
  return n ? `${n} pixels differ, inside ${box.left},${box.top} to ${box.right},${box.bottom}` : "";
}

const layout = () =>
  page.evaluate(() => {
    const out: Record<string, [number, number, number, number, string] | null> = {};
    for (const sel of ["header.bar", "#left", ".center", "#stage", "#captionBar", ".center > .transport", "#inspector", "#timeline", "#chat", "#undo", "#render", "#chatToggle", "#aspect", "#script"]) {
      const el = document.querySelector<HTMLElement>(sel);
      const r = el?.getBoundingClientRect();
      out[sel] = el && r ? [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height), el.parentElement?.id || el.parentElement?.className || ""] : null;
    }
    return out;
  });
/**
 * The layout with nothing passing in the top bar. The "preparing" mark comes and goes with the
 * background work, at any time after the page opened, and while it shows at 1360 px the
 * project's name shrinks and what follows it (undo) moves: a layout noted then never comes back.
 */
const calmLayout = async () => {
  for (;;) {
    await page.waitForFunction(() => document.getElementById("prep")!.hidden && document.getElementById("save")!.classList.contains("saved"), null, { timeout: 30_000 });
    const now = await layout();
    if (await page.evaluate(() => document.getElementById("prep")!.hidden && document.getElementById("save")!.classList.contains("saved"))) return now;
  }
};
/** What is not where it was, in words ("" = everything is): the failure names it. */
const moved = async (before: Awaited<ReturnType<typeof layout>>) => {
  const now = await layout();
  return Object.keys(before)
    .filter((k) => JSON.stringify(before[k]) !== JSON.stringify(now[k]))
    .map((k) => `${k}: ${JSON.stringify(before[k])} -> ${JSON.stringify(now[k])}`)
    .join("; ");
};

beforeAll(async () => {
  dir = await freshDir("text-mode-ui");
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
  await writeFile(path.join(cache, "fala.json"), JSON.stringify({ transcript: transcript("fala", TEXTS), analysis: null }));
  const file = path.join(dir, "Texto.chris");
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
        { id: "c1", asset: "fala", track: "v1", start: 0, in: 0, out: 10 },
        { id: "c2", asset: "outra", track: "v1", start: 10, in: 0, out: 2 },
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
    window.__tm = () => (window.chrisCut as unknown as { textMode: TextModeHook }).textMode;
  });
  await page.goto(srv.url);
  await page.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 90_000 });
  await page.evaluate(() => window.chrisCut.seek(1));
  // The light preview copies are ready (the top bar's "preparing" mark is gone), so the layout holds still.
  await page.waitForFunction(() => document.getElementById("prep")!.hidden && document.getElementById("save")!.classList.contains("saved"), null, { timeout: 60_000 });
});

afterAll(async () => {
  await browser?.close();
  await srv?.close();
});

describe("Text mode: the shell", () => {
  it("Timeline mode: the switch shows Timeline active, Text is no longer a tab, Render is there, Finish is not", async () => {
    expect(await page.locator("#leftTabs [data-tab=script]").count()).toBe(0);
    const tl = page.locator("[data-act=mode-timeline]");
    const tx = page.locator("[data-act=mode-text]");
    expect(await tl.getAttribute("aria-pressed")).toBe("true");
    expect(await tx.getAttribute("aria-pressed")).toBe("false");
    expect(await tl.textContent()).toBe(t("textShell.timeline"));
    expect(await tx.textContent()).toBe(t("script.tab"));
    expect(await tx.getAttribute("data-tip")).toBe(t("script.tabTip"));
    expect(await tx.getAttribute("data-key")).toBe("T");
    // Right after the undo/redo group.
    expect(await page.evaluate(() => document.querySelector(".ibar")!.nextElementSibling!.className)).toBe("mode-switch");
    expect(await visible("#render")).toBe(true);
    expect(await visible("[data-act=text-finish]")).toBe(false);
    expect(await visible("#textMode")).toBe(false);
  });

  it("the switch enters: full screen, three columns (text, preview, assistant), Render hidden; Finish leaves and the Timeline layout is back exactly", async () => {
    await page.mouse.move(700, 450);
    const before = await calmLayout();
    // (every thumbnail in its place first: one that arrived later was a difference that stayed, seen under load)
    await thumbsLoaded(page);
    const shotBefore = await page.screenshot();
    await openTextMode(page);
    expect(await page.evaluate(() => document.body.classList.contains("texto"))).toBe(true);
    expect(await page.locator("[data-act=mode-text]").getAttribute("aria-pressed")).toBe("true");
    expect(await page.locator("[data-act=mode-timeline]").getAttribute("aria-pressed")).toBe("false");
    // Fills the window below the top bar.
    const bar = await box("header.bar");
    const tm = await box("#textMode");
    expect(tm.x).toBe(0);
    expect(Math.round(tm.width)).toBe(1360);
    expect(Math.round(tm.y)).toBe(Math.round(bar.y + bar.height));
    expect(Math.round(tm.y + tm.height)).toBe(900);
    // The left panel, the inspector and the full timeline are hidden; Render too. Finish shows; Undo is an icon, as on the timeline.
    for (const sel of ["#left", "#inspector", "#timeline", "#render", "#aspect", "#settings"]) expect(await visible(sel), sel).toBe(false);
    expect(await visible("[data-act=text-finish]")).toBe(true);
    expect(await page.locator("[data-act=text-finish]").textContent()).toBe(t("textShell.finish"));
    expect(await page.locator("#undo .ib-label").isVisible()).toBe(false);
    expect(await page.locator("#undo").getAttribute("data-tip")).toBe(t("shortcuts.undo"));
    expect(await page.locator("[data-act=assistant-toggle] .chat-toggle-text").textContent()).toBe(t("textShell.assistant"));
    // The editor (the existing Text screen) in the content column; the preview and the assistant in their own.
    expect(await page.evaluate(() => window.__tm().screen)).toBe("editor");
    expect(await visible(".tm-content #script .script")).toBe(true);
    expect(await visible(".tm-preview #stage #preview")).toBe(true);
    expect(await visible(".tm-preview #play")).toBe(true);
    expect(await page.locator(".tm-preview .tm-col-title").textContent()).toBe(t("textShell.preview"));
    expect(await visible(".tm-assist .tm-chat > .chat.docked")).toBe(true);
    expect(await page.locator(".tm-assist .tm-assist-title").textContent()).toBe(t("textShell.assistant"));
    // 3.4: no caption bar over the preview; it moves with the stage (3.3) but stays hidden.
    expect(await page.locator(".tm-preview #captionBar").count()).toBe(1);
    expect(await visible("#captionBar")).toBe(false);
    // 3.5: the column's header and chips are the only ones; the docked chat's empty conversation shows
    // no second "Claude · Text" title, lead text, credits note or example prompts; the field stays.
    await expect.poll(() => page.locator(".tm-chat .chat-empty").count()).toBe(1);
    for (const sel of [".tm-chat .chat-empty", ".tm-chat .chat-title", ".tm-chat .chat-screen-chip", ".tm-chat .chat-cost"]) expect(await visible(sel), sel).toBe(false);
    expect(await page.locator(".tm-chat .chat-example").filter({ visible: true }).count()).toBe(0);
    expect(await visible(".tm-chat textarea")).toBe(true);
    // Only the play button of the transport, and the time as m:ss.
    for (const sel of ["#toStart", "#prevFrame", "#nextFrame", "#toEnd", "#help"]) expect(await visible(sel), sel).toBe(false);
    expect(await page.locator(".tm-time").textContent()).toBe("00:01");
    if (shotDir) await page.screenshot({ path: path.join(shotDir, "text-mode-1360.png") });

    await page.locator("[data-act=text-finish]").click();
    await page.locator("#textMode").waitFor({ state: "hidden" });
    expect(await page.evaluate(() => document.body.classList.contains("texto"))).toBe(false);
    expect(await page.locator("[data-act=mode-timeline]").getAttribute("aria-pressed")).toBe("true");
    expect(await visible("#render")).toBe(true);
    await page.mouse.move(700, 450);
    await expect.poll(() => moved(before)).toBe("");
    // The same picture (the preview is fitted back to its place): no pixel off by more than anti-aliasing.
    await expect.poll(async () => changedPixels(await page.screenshot(), shotBefore)).toBe("");
  });

  it("the three columns never wrap: side by side at 1360 and at 1100 px wide; nothing below them but the bottom rows", async () => {
    for (const width of [1360, 1100]) {
      await page.setViewportSize({ width, height: 800 });
      await openTextMode(page);
      const content = await box(".tm-content");
      const preview = await box(".tm-preview");
      const assist = await box(".tm-assist");
      expect(Math.round(preview.width), `preview @${width}`).toBe(270);
      expect(Math.round(assist.width), `assistant @${width}`).toBe(290);
      expect(Math.round(content.x + content.width)).toBeLessThanOrEqual(Math.round(preview.x));
      expect(Math.round(preview.x + preview.width)).toBeLessThanOrEqual(Math.round(assist.x));
      expect(Math.round(assist.x + assist.width)).toBe(width);
      expect(Math.round(preview.y)).toBe(Math.round(content.y));
      expect(Math.round(assist.y)).toBe(Math.round(content.y));
      expect(content.width).toBeGreaterThanOrEqual(520);
      // The columns run down to the compact timeline: the editor has no footer row (its Finish is the top bar's).
      const tl = await box(".tm-tl");
      expect(await visible(".tm-foot")).toBe(false);
      expect(Math.round(content.y + content.height)).toBe(Math.round(tl.y));
      expect(Math.round(tl.y + tl.height)).toBe(800);
      expect(tl.height).toBeGreaterThan(0);
      // The top bar fits: the Finish button is inside the window.
      const finish = await box("[data-act=text-finish]");
      expect(finish.x + finish.width).toBeLessThanOrEqual(width);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
      if (shotDir) await page.screenshot({ path: path.join(shotDir, `text-mode-${width}.png`) });
      await closeTextMode(page);
    }
    await page.setViewportSize({ width: 1360, height: 900 });
  });

  it("Timeline mode at 1100 px wide: the top bar does not overflow; Render and the assistant button stay on screen", async () => {
    await page.setViewportSize({ width: 1100, height: 800 });
    const fits = async () => {
      const bar = await box("header.bar");
      for (const sel of ["#render", "#chatToggle", "[data-act=mode-timeline]", "[data-act=mode-text]", "#settings", "#undo"]) {
        const b = await box(sel);
        expect(b.x, sel).toBeGreaterThanOrEqual(0);
        expect(b.x + b.width, sel).toBeLessThanOrEqual(bar.x + bar.width);
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(1100);
    };
    await fits();
    // The project name gave way (a short chip). W17 (spec 9.2): the switch keeps its names at 1100 px (before the
    // designer's answer it dropped them below 1200 px); they also stay as aria-label and tooltip.
    expect((await box("#projectName")).width).toBeLessThan(260);
    expect(await visible("[data-act=mode-text] .mode-label")).toBe(true);
    expect(await visible("[data-act=mode-timeline] .mode-label")).toBe(true);
    expect(await page.locator("[data-act=mode-text]").getAttribute("aria-label")).toBe(t("script.tab"));
    expect(await page.locator("[data-act=mode-timeline]").getAttribute("aria-label")).toBe(t("textShell.timeline"));
    expect(await page.locator("[data-act=mode-timeline]").getAttribute("data-tip")).toBe(t("textShell.keyToggle"));
    // While the "preparing" mark shows too.
    await page.evaluate(() => {
      const p = document.getElementById("prep")!;
      p.hidden = false;
      p.innerHTML = `<span class="ii" style="display:inline-block;width:13px"></span><span class="prep-n">2 · 34%</span>`;
    });
    await fits();
    await page.evaluate(() => {
      const p = document.getElementById("prep")!;
      p.hidden = true;
      p.textContent = "";
    });
    await page.setViewportSize({ width: 1360, height: 900 });
  });

  it("W17: Timeline mode keeps the switch's names at 1200 and 1100 px (other things shrink first); icons only below 1100 px", async () => {
    await page.setViewportSize({ width: 1360, height: 800 });
    const wide = { settings: (await box("#settings")).width, render: (await box("#render")).width };
    // (an earlier test's edit may still be saving)
    await page.waitForFunction(() => document.getElementById("save")!.classList.contains("saved"), null, { timeout: 30_000 });
    expect(await page.locator("#save").textContent()).toBe(t("main.saved"));
    const saveWide = (await box("#save")).width;
    const prep = async (on: boolean) =>
      page.evaluate((on) => {
        const p = document.getElementById("prep")!;
        p.hidden = !on;
        p.innerHTML = on ? `<span class="ii" style="display:inline-block;width:13px"></span><span class="prep-n">2 · 34%</span>` : "";
      }, on);
    /** Everything of the bar inside it, nothing squeezed (icon buttons and Render keep their width). */
    const fits = async (width: number) => {
      const r = await page.evaluate(() => {
        const bar = document.querySelector("header.bar")!;
        const b = bar.getBoundingClientRect();
        const out = [...bar.children]
          .filter((e) => getComputedStyle(e).display !== "none")
          .filter((e) => {
            const x = e.getBoundingClientRect();
            return x.width > 0 && (x.left < b.left - 0.5 || x.right > b.right + 0.5);
          })
          .map((e) => e.id || e.className);
        return { out, overflow: bar.scrollWidth - bar.clientWidth };
      });
      expect(r.out, `${width} px`).toEqual([]);
      expect(r.overflow, `${width} px`).toBeLessThanOrEqual(0);
      expect((await box("#settings")).width, `${width} px`).toBeCloseTo(wide.settings, 0);
      expect((await box("#render")).width, `${width} px`).toBeCloseTo(wide.render, 0);
    };
    for (const width of [1200, 1100]) {
      await page.setViewportSize({ width, height: 800 });
      for (const on of [false, true]) {
        await prep(on);
        await fits(width);
        // Icon + word on both buttons of the switch.
        for (const act of ["mode-timeline", "mode-text"]) {
          expect(await visible(`[data-act=${act}] .mode-label`), `${width} px`).toBe(true);
          expect(await page.locator(`[data-act=${act}] .mode-label`).evaluate((e) => e.getBoundingClientRect().width), `${width} px`).toBeGreaterThan(20);
        }
      }
      await prep(false);
      // Shrunk first: the project name (a chip with an ellipsis) and the "Saved" mark (an icon; its word stays for screen readers).
      expect((await box("#projectName")).width).toBeLessThan(260);
      const save = await box("#save");
      expect(save.width).toBeLessThan(saveWide);
      expect(save.width).toBeLessThanOrEqual(18);
      expect(await page.locator("#save").textContent()).toBe(t("main.saved"));
      expect(await page.locator("#save").evaluate((e) => getComputedStyle(e, "::before").maskImage || getComputedStyle(e, "::before").webkitMaskImage)).toContain("svg");
    }
    // Below 1100 px (the spec's minimum) the switch shows icons only, its names as aria-label and tooltip.
    await page.setViewportSize({ width: 1099, height: 800 });
    expect(await visible("[data-act=mode-text] .mode-label")).toBe(false);
    expect(await visible("[data-act=mode-timeline] .mode-label")).toBe(false);
    expect(await page.locator("[data-act=mode-text]").getAttribute("aria-label")).toBe(t("script.tab"));
    expect(await page.locator("[data-act=mode-timeline]").getAttribute("aria-label")).toBe(t("textShell.timeline"));
    // Text mode is not touched by this: at 1100 px its Saved mark keeps its word.
    await page.setViewportSize({ width: 1100, height: 800 });
    await openTextMode(page);
    expect((await box("#save")).width).toBeGreaterThan(18);
    expect(await visible("[data-act=mode-text] .mode-label")).toBe(true);
    await closeTextMode(page);
    await page.setViewportSize({ width: 1360, height: 900 });
  });

  it("the switch's Timeline button leaves too; Finish is green; the Assistant button is filled while the column shows, outline while collapsed", async () => {
    await page.mouse.move(700, 450);
    const before = await calmLayout();
    // (polled: the button eases its colour)
    const bg = (sel: string) => page.evaluate((s) => getComputedStyle(document.querySelector(s)!).backgroundColor, sel);
    const color = (v: string) =>
      page.evaluate((x) => {
        const d = document.body.appendChild(Object.assign(document.createElement("div"), { style: `background: ${x}` }));
        const c = getComputedStyle(d).backgroundColor;
        d.remove();
        return c;
      }, v);
    await openTextMode(page);
    await expect.poll(() => bg("[data-act=text-finish]")).toBe(await color("var(--audio)"));
    const toggle = "[data-act=assistant-toggle]";
    expect(await page.locator(toggle).getAttribute("aria-pressed")).toBe("true");
    await expect.poll(() => bg(toggle)).toBe(await color("var(--accent)"));
    await page.locator("[data-act=assistant-collapse]").click();
    expect(await page.locator(toggle).getAttribute("aria-pressed")).toBe("false");
    await expect.poll(() => bg(toggle)).toBe(await color("transparent"));
    await page.locator(toggle).click();
    await expect.poll(() => bg(toggle)).toBe(await color("var(--accent)"));
    // Leaving through the switch: Text mode is gone, the layout is back, and the button is the plain chat toggle again.
    await page.locator("[data-act=mode-timeline]").click();
    await page.locator("#textMode").waitFor({ state: "hidden" });
    expect(await page.evaluate(() => document.body.classList.contains("texto"))).toBe(false);
    expect(await page.locator("[data-act=mode-timeline]").getAttribute("aria-pressed")).toBe("true");
    expect(await page.locator("[data-act=mode-text]").getAttribute("aria-pressed")).toBe("false");
    expect(await page.locator(toggle).getAttribute("aria-pressed")).toBeNull();
    await page.mouse.move(700, 450);
    await expect.poll(() => moved(before)).toBe("");
  });

  it("T toggles the mode (not while typing); Esc does not leave", async () => {
    await page.locator("#timeline").click({ position: { x: 5, y: 5 } });
    await page.keyboard.press("t");
    await page.locator("#textMode").waitFor({ state: "visible" });
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    expect(await visible("#textMode")).toBe(true);
    // Typing a T in the assistant's message box types it.
    await page.locator(".tm-chat textarea").click();
    await page.keyboard.press("t");
    expect(await visible("#textMode")).toBe(true);
    expect(await page.inputValue(".tm-chat textarea")).toBe("t");
    await page.locator(".tm-chat textarea").fill("");
    await page.locator(".tm-preview .tm-col-title").click();
    await page.keyboard.press("t");
    await page.locator("#textMode").waitFor({ state: "hidden" });
    // The "?" panel lists T and Esc in the Text group.
    await page.keyboard.press("Shift+Slash");
    await page.locator("dialog.shortcuts .sc-cat", { hasText: t("script.tab") }).click();
    const list = page.locator("dialog.shortcuts .sc-list");
    await expect.poll(() => list.textContent()).toContain(t("textShell.keyToggle"));
    expect(await list.textContent()).toContain(t("textShell.keyEsc"));
    await page.locator("dialog.shortcuts .x").click();
    await page.locator("dialog.shortcuts").waitFor({ state: "hidden" });
  });

  it("one undo history: an edit made in Text mode is undone in Timeline mode", async () => {
    await openTextMode(page);
    const name = await page.evaluate(() => window.chrisCut.store.project.name ?? null);
    await page.evaluate(() => window.chrisCut.store.apply({ ...window.chrisCut.store.project, name: "In Text mode" }));
    await closeTextMode(page);
    expect(await page.evaluate(() => window.chrisCut.store.project.name)).toBe("In Text mode");
    await page.locator("#undo").click();
    await expect.poll(() => page.evaluate(() => window.chrisCut.store.project.name ?? null)).toBe(name);
  });

  it("the assistant column collapses (the top-bar button shows it again) and the choice is remembered", async () => {
    await openTextMode(page);
    const toggle = page.locator("[data-act=assistant-toggle]");
    expect(await toggle.getAttribute("aria-pressed")).toBe("true");
    const wide = (await box(".tm-content")).width;
    await page.locator("[data-act=assistant-collapse]").click();
    expect(await visible(".tm-assist")).toBe(false);
    expect(await toggle.getAttribute("aria-pressed")).toBe("false");
    expect((await box(".tm-content")).width).toBeGreaterThan(wide + 250);
    expect(JSON.parse((await page.evaluate(() => localStorage.getItem("chrisCut.textPrefs")))!).assistantOpen).toBe(false);
    // Remembered across a reload (and Text mode itself reopens: it is saved in the view).
    await page.reload();
    await page.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 90_000 });
    await openTextMode(page);
    expect(await visible(".tm-assist")).toBe(false);
    await toggle.click();
    expect(await visible(".tm-assist")).toBe(true);
    expect(await toggle.getAttribute("aria-pressed")).toBe("true");
    expect(await visible(".tm-assist .tm-chat > .chat")).toBe(true);
    await closeTextMode(page);
    // In Timeline mode the button still opens the chat column.
    expect(await page.evaluate(() => document.body.classList.contains("chat-open"))).toBe(false);
    await toggle.click();
    expect(await page.evaluate(() => document.body.classList.contains("chat-open"))).toBe(true);
    await toggle.click();
  });

  it("a screen that is not registered falls back to the editor", async () => {
    await openTextMode(page);
    // (made-up ids: every screen of the journey registers itself now)
    for (const id of ["nope", "not-a-screen"]) {
      await page.evaluate((s) => window.__tm().go(s), id);
      expect(await page.evaluate(() => window.__tm().screen)).toBe("editor");
      expect(await visible(".tm-screen-editor .script")).toBe(true);
    }
    await closeTextMode(page);
  });

  it("screens drive the footer and the chips; Text mode has no step bar and always opens on the editor", async () => {
    await page.evaluate(() => {
      const w = window as unknown as Record<string, number>;
      const tm = window.__tm();
      tm.register({
        id: "sources",
        mount(host, ctx) {
          host.append(Object.assign(document.createElement("h1"), { textContent: "S1", className: "fake-s1" }));
          (window as unknown as { __s1: FakeCtx }).__s1 = ctx;
          ctx.setChips([{ title: "Which files have speech?", prompt: "Which files of this project have speech?" }], "sources");
          ctx.setFooter({ back: { label: "Back", onClick: () => (w.back = (w.back ?? 0) + 1) }, next: { step: "Transcription", what: "transcribes 2 files · 1:00", onClick: () => ctx.go("cuts") } });
          return () => (w.unmounted = (w.unmounted ?? 0) + 1);
        },
      });
      tm.register({
        id: "cuts",
        mount(host, ctx) {
          host.append(Object.assign(document.createElement("h1"), { textContent: "S2", className: "fake-s2" }));
          ctx.setFooter({ next: { step: "Review cuts", busy: true, onClick: () => (w.busyClicked = 1) }, secondary: { label: "Cut nothing", icon: "check", onClick: () => {} } });
          return () => {};
        },
      });
    });
    await openTextMode(page);
    await page.evaluate(() => window.__tm().go("sources"));
    expect(await visible(".fake-s1")).toBe(true);
    // No step bar on any screen (docs/AI-JOURNEY.md 24).
    expect(await page.locator(".tm-steps, [data-act=journey-step]").count()).toBe(0);
    expect(await page.locator("[data-act=journey-skip]").count()).toBe(0);
    // Footer: Back on the left, the next button with its two lines.
    expect(await page.locator("[data-act=journey-back]").textContent()).toBe("Back");
    expect(await page.locator("[data-act=journey-next] .tm-next-what").textContent()).toBe(`${t("textShell.nextStep")} · transcribes 2 files · 1:00`);
    expect(await page.locator("[data-act=journey-next] .tm-next-step").textContent()).toBe("Transcription");
    const back = await box("[data-act=journey-back]");
    const next = await box("[data-act=journey-next]");
    expect(back.x).toBeLessThan(next.x);
    expect(Math.round(next.height)).toBe(52);
    // Chips: the screen's line and the fixed chip (no AI chips yet); a click puts its prompt in the assistant.
    expect(await page.locator(".tm-chips-line").textContent()).toBe(t("textShell.chipsStep"));
    expect(await page.locator("[data-act=assistant-chip]").allTextContents()).toEqual(["Which files have speech?"]);
    // A screen with words selected asks for the selection's line.
    await page.evaluate(() => (window as unknown as { __s1: FakeCtx }).__s1.setChips([{ title: "Which files have speech?", prompt: "Which files of this project have speech?" }], "sources", { selection: true }));
    expect(await page.locator(".tm-chips-line").textContent()).toBe(t("textShell.chipsSelection"));
    await page.evaluate(() => (window as unknown as { __s1: FakeCtx }).__s1.setChips([{ title: "Which files have speech?", prompt: "Which files of this project have speech?" }], "sources"));
    expect(await page.locator(".tm-chips-line").textContent()).toBe(t("textShell.chipsStep"));
    await page.locator("[data-act=assistant-chip]").click();
    expect(await page.inputValue(".tm-chat textarea")).toBe("Which files of this project have speech?");
    await page.locator(".tm-chat textarea").fill("");
    await page.locator("[data-act=journey-back]").click();
    expect(await page.evaluate(() => (window as unknown as Record<string, number>).back)).toBe(1);

    // Next: a busy next button (grey, not clickable, opens by itself).
    await page.locator("[data-act=journey-next]").click();
    expect(await visible(".fake-s2")).toBe(true);
    expect(await page.evaluate(() => (window as unknown as Record<string, number>).unmounted)).toBe(1);
    expect(await page.locator("[data-act=journey-back]").count()).toBe(0);
    expect(await page.locator("[data-act=journey-secondary]").textContent()).toBe("Cut nothing");
    expect(await page.locator("[data-act=journey-next]").isDisabled()).toBe(true);
    expect(await page.locator("[data-act=journey-next] .tm-next-what").textContent()).toBe(t("textShell.opensByItself"));
    expect(await page.locator("[data-act=journey-next] .tm-spinner").count()).toBe(1);
    // No fixed chips here: the line and the chips are gone.
    expect(await visible(".tm-chips-line")).toBe(false);
    expect(await page.locator(".tm-steps").count()).toBe(0);
    if (shotDir) await page.screenshot({ path: path.join(shotDir, "text-mode-screen.png") });

    // Leaving from a tool and coming back opens the editor (nothing is reopened half way).
    await closeTextMode(page);
    await openTextMode(page);
    await expect.poll(() => page.evaluate(() => window.__tm().screen)).toBe("editor");
    expect(await page.locator(".tm-steps").count()).toBe(0);
    await closeTextMode(page);
  });

  it("the keyboard works the screens: Enter and Space press the focused button (Space plays from the page), arrows move between a radio group's radios", async () => {
    await page.evaluate(() => {
      const w = window as unknown as Record<string, number>;
      w.kBack = 0;
      w.kNext = 0;
      window.__tm().register({
        id: "sources",
        mount(host, ctx) {
          host.append(Object.assign(document.createElement("h1"), { textContent: "Keys", className: "fake-keys" }));
          ctx.setFooter({ back: { label: "Back", onClick: () => w.kBack++ }, next: { step: "Cuts", what: "keys", onClick: () => w.kNext++ } });
          return () => {};
        },
      });
    });
    const counts = () => page.evaluate(() => [(window as unknown as Record<string, number>).kBack, (window as unknown as Record<string, number>).kNext]);
    const playing = () => page.evaluate(() => window.chrisCut.state().playing);
    const pause = () => page.evaluate(() => window.chrisCut.engine.pause());
    await openTextMode(page);
    await page.evaluate(() => window.__tm().go("sources"));
    await page.locator(".fake-keys").waitFor();
    await page.evaluate(() => window.chrisCut.seek(1));
    // Enter on the focused next button presses it (and nothing plays).
    await page.locator("[data-act=journey-next]").focus();
    await page.keyboard.press("Enter");
    await expect.poll(counts).toEqual([0, 1]);
    expect(await playing()).toBe(false);
    // Space on a button reached with Tab presses it, and does not play.
    await page.locator("[data-act=journey-back]").focus();
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => (document.activeElement as HTMLElement).dataset.act)).toBe("journey-next");
    await page.keyboard.press(" ");
    await expect.poll(counts).toEqual([0, 2]);
    expect(await playing()).toBe(false);
    // Space with the focus on the page plays and pauses.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press(" ");
    await expect.poll(playing).toBe(true);
    await page.keyboard.press(" ");
    await expect.poll(playing).toBe(false);
    // A button that only kept the focus after a mouse click: Space plays, it does not press it again.
    await page.locator("[data-act=journey-back]").click();
    await expect.poll(counts).toEqual([1, 2]);
    await page.keyboard.press(" ");
    await expect.poll(playing).toBe(true);
    await pause();
    expect(await counts()).toEqual([1, 2]);

    // S3's "what" radios: the arrows move the choice and the focus, and never step the video.
    await page.evaluate(() => window.chrisCut.seek(1));
    const at = await page.evaluate(() => window.chrisCut.state().time);
    await page.evaluate(() => window.__tm().go("captions"));
    const what = page.locator("[data-act=cap-what]");
    await what.first().waitFor();
    const checked = () => page.locator('[data-act=cap-what][aria-checked="true"]').getAttribute("data-what");
    const focused = () => page.evaluate(() => (document.activeElement as HTMLElement).dataset.what ?? null);
    expect(await checked()).toBe("all");
    await page.locator('[data-act=cap-what][data-what="all"]').focus();
    await page.keyboard.press("ArrowLeft");
    await expect.poll(checked).toBe("none");
    expect(await focused()).toBe("none");
    await page.keyboard.press("ArrowRight");
    await expect.poll(checked).toBe("all");
    expect(await focused()).toBe("all");
    expect(await page.evaluate(() => window.chrisCut.state().time)).toBe(at);
    // S3 shows one font control: the panel's (no caption bar over the preview).
    expect(await visible("#captionBar")).toBe(false);
    expect(await page.locator("[data-act=cap-font]").filter({ visible: true }).count()).toBe(1);

    // The editor's toolbar: Enter on "More actions" opens it (the text does not take the key).
    await page.evaluate(() => window.__tm().go("editor"));
    await expect.poll(() => page.evaluate(() => window.__tm().screen)).toBe("editor");
    const more = page.locator("[data-act=text-more]");
    await more.focus();
    await page.keyboard.press("Enter");
    await expect.poll(() => more.getAttribute("aria-expanded")).toBe("true");
    await more.focus();
    await page.keyboard.press("Enter");
    await expect.poll(() => more.getAttribute("aria-expanded")).toBe("false");
    await closeTextMode(page);
    expect(errors).toEqual([]);
  });

  it("the Timeline's job cards: a transcription's stays out of Text mode (its screen shows it); a render's shows clear of the assistant column", async () => {
    await openTextMode(page);
    await page.evaluate(() => {
      (window.chrisCut as unknown as { showJob(job: unknown): void }).showJob({ id: "kj-tr", type: "transcribe", label: "fala", status: "running", progress: 0.6, stage: "Analyzing", createdAt: Date.now() });
      (window.chrisCut as unknown as { showJob(job: unknown): void }).showJob({ id: "kj-rd", type: "render", label: "render", status: "running", progress: 0.3, createdAt: Date.now() });
    });
    const tr = page.locator('#jobs .job[data-type="transcribe"]');
    const rd = page.locator('#jobs .job[data-type="render"]');
    expect(await tr.count()).toBe(1);
    expect(await tr.isVisible()).toBe(false);
    expect(await rd.isVisible()).toBe(true);
    const card = (await rd.boundingBox())!;
    const assist = await box(".tm-assist");
    expect(card.x + card.width).toBeLessThanOrEqual(assist.x);
    // Back in Timeline mode the transcription's card shows again.
    await closeTextMode(page);
    expect(await tr.isVisible()).toBe(true);
    await page.mouse.move(5, 890);
    await page.evaluate(() => {
      (window.chrisCut as unknown as { showJob(job: unknown): void }).showJob({ id: "kj-tr", type: "transcribe", label: "fala", status: "canceled", progress: 0.6, createdAt: Date.now() });
      (window.chrisCut as unknown as { showJob(job: unknown): void }).showJob({ id: "kj-rd", type: "render", label: "render", status: "canceled", progress: 0.3, createdAt: Date.now() });
    });
    await expect.poll(() => page.locator("#jobs .job").count(), { timeout: 10_000 }).toBe(0);
    expect(errors).toEqual([]);
  });

  it("E4: leaving shows what the journey added in this visit, over the preview", async () => {
    await openTextMode(page);
    await page.evaluate(() => Object.assign(window.__tm().journey.added, { cuts: 52, captions: 41, jumpZoom: true }));
    await closeTextMode(page);
    const toast = page.locator(".center #stage .tm-toast");
    expect(await toast.textContent()).toBe(`${t("textShell.cutsApplied.other", { n: "52" })} · ${t("textShell.captionsCreated.other", { n: "41" })} · ${t("textShell.zoomOn")}`);
    // Only what happened, and nothing when nothing did.
    await openTextMode(page);
    expect(await page.locator(".tm-toast").count()).toBe(0);
    await closeTextMode(page);
    expect(await page.locator(".tm-toast").count()).toBe(0);
    expect(errors).toEqual([]);
  });
});

describe("Text mode: the preview's own project and saves", () => {
  const project = () => page.evaluate(() => structuredClone(window.chrisCut.store.project));
  const onDisk = async () => JSON.parse(await readFile(path.join(dir, "Texto.chris"), "utf8")) as { name?: string; subtitles?: { items?: unknown[]; style?: Record<string, unknown> } };
  const saved = () => page.waitForFunction(() => window.chrisCut.store.saveState === "saved", null, { timeout: 30_000 });

  it("a save that is pending while a transient preview shows writes the committed project, never the transient one", async () => {
    await saved();
    const name = (await project()).name ?? null;
    const bodies: string[] = [];
    const spy = (r: import("playwright").Request) => {
      if (r.method() === "PUT" && new URL(r.url()).pathname === "/api/project") bodies.push(r.postData() ?? "");
    };
    page.on("request", spy);
    // An edit (saved 400 ms later), then a live preview over it (a hovered style, a drag) that is still on show when the save runs.
    await page.evaluate(() => {
      const s = window.chrisCut.store;
      s.apply({ ...s.project, name: "Committed" });
      s.transient({ ...s.project, name: "Transient preview" });
    });
    await expect.poll(async () => (await onDisk()).name, { timeout: 15_000 }).toBe("Committed");
    await saved();
    expect(await page.evaluate(() => window.chrisCut.store.project.name)).toBe("Transient preview");
    expect(bodies.length).toBeGreaterThan(0);
    expect(bodies.some((b) => b.includes("Transient preview"))).toBe(false);
    // Cancelled: nothing more to save; the edit is one undo away.
    await page.evaluate(() => window.chrisCut.store.cancel());
    expect(await page.evaluate(() => window.chrisCut.store.saveState)).toBe("saved");
    await page.evaluate(() => window.chrisCut.store.undo());
    await expect.poll(async () => (await onDisk()).name ?? null, { timeout: 15_000 }).toBe(name);
    page.off("request", spy);
    expect(bodies.some((b) => b.includes("Transient preview"))).toBe(false);
  });

  it("S3 on a project with no captions: the preview shows the captions Next would create (never in the project); dragging one moves the real style, one undo step", async () => {
    expect((await project()).subtitles.items).toEqual([]);
    await openTextMode(page);
    await page.evaluate(() => window.chrisCut.seek(1.2));
    await page.evaluate(() => window.__tm().go("captions"));
    expect(await page.evaluate(() => window.__tm().screen)).toBe("captions");
    // The captions show on the preview, with the frame (no click needed) and the handles' tooltip.
    const sub = page.locator("#overlay .subtitle").filter({ visible: true }).first();
    await expect.poll(() => page.locator("#overlay .subtitle").count(), { timeout: 15_000 }).toBeGreaterThan(0);
    await expect.poll(() => page.locator(".sub-box").isVisible()).toBe(true);
    expect(await page.locator(".sub-box").getAttribute("data-tip")).toBe(t("textShell.captionHandlesTip"));
    // No caption bar over the preview here either: the S3 panel styles the captions.
    expect(await visible("#captionBar")).toBe(false);
    // …but the project has none, and none is saved.
    await saved();
    expect((await project()).subtitles.items).toEqual([]);
    expect((await onDisk()).subtitles?.items ?? []).toEqual([]);
    const style0 = (await project()).subtitles.style;
    const undoBefore = await page.evaluate(() => window.chrisCut.store.canUndo);

    // Drag the caption up: the real project's style moves; still no caption in it.
    const b = (await sub.boundingBox())!;
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    await page.mouse.down();
    await page.mouse.move(b.x + b.width / 2 + 3, b.y + b.height / 2 - 40, { steps: 6 });
    await page.mouse.up();
    let p = await project();
    expect(p.subtitles.items).toEqual([]);
    expect(p.subtitles.style.y).toBeDefined();
    expect(p.subtitles.style.y!).toBeLessThan(style0.y ?? 320 * 0.8);
    // The preview follows the moved style.
    const b2 = (await sub.boundingBox())!;
    expect(b2.y).toBeLessThan(b.y - 10);
    // A corner makes the text bigger, also on the real style.
    const corner = page.locator(".sub-box .sh.br");
    await expect.poll(() => corner.isVisible()).toBe(true);
    const c = (await corner.boundingBox())!;
    const size0 = p.subtitles.style.fontSize;
    await page.mouse.move(c.x + c.width / 2, c.y + c.height / 2);
    await page.mouse.down();
    await page.mouse.move(c.x + c.width / 2 + 30, c.y + c.height / 2 + 15, { steps: 6 });
    await page.mouse.up();
    p = await project();
    expect(p.subtitles.style.fontSize).toBeGreaterThan(size0);
    expect(p.subtitles.items).toEqual([]);
    await saved();
    expect((await onDisk()).subtitles?.items ?? []).toEqual([]);
    expect((await onDisk()).subtitles?.style?.fontSize).toBe(p.subtitles.style.fontSize);
    // Each gesture is one undo step: two undos give the style back.
    await page.evaluate(() => window.chrisCut.store.undo());
    expect((await project()).subtitles.style.fontSize).toBe(size0);
    await page.evaluate(() => window.chrisCut.store.undo());
    expect((await project()).subtitles.style).toEqual(style0);
    expect(await page.evaluate(() => window.chrisCut.store.canUndo)).toBe(undoBefore);

    // Leaving the screen gives the preview back: no caption on it any more.
    await page.locator("[data-act=journey-back]").click();
    await expect.poll(() => page.locator("#overlay .subtitle").count()).toBe(0);
    // PreviewHandles hides the frame on its next animation frame: poll, do not read once.
    await expect.poll(() => page.locator(".sub-box").isVisible()).toBe(false);
    await closeTextMode(page);
    expect(errors).toEqual([]);
  });

  it("S3 with a last look (D2) that has a position: a drag moves the caption, and Next creates the captions where the preview showed them", async () => {
    const p0 = await project();
    expect(p0.subtitles.items).toEqual([]);
    // The person put captions high up in an earlier project (remembered as the last look), then
    // this project went back to its own look under another name (a change of project is not remembered).
    const LAST_Y = 110;
    await page.evaluate((y) => {
      const s = window.chrisCut.store;
      s.apply({ ...s.project, subtitles: { ...s.project.subtitles, style: { ...s.project.subtitles.style, y } } });
    }, LAST_Y);
    const lastY = () => page.evaluate(async () => ((await (await fetch("/api/settings")).json()) as { captionStyleLast?: { place?: { y?: number } } }).captionStyleLast?.place?.y);
    await expect.poll(lastY, { timeout: 10_000 }).toBe(LAST_Y);
    await page.evaluate((p) => window.chrisCut.store.apply({ ...p, name: `${p.name ?? "Texto"} 2` }), p0);
    await page.evaluate(() => (window.__tm() as unknown as { journeys: Map<string, unknown> }).journeys.clear());
    expect((await project()).subtitles.style.y).toBe(p0.subtitles.style.y);

    await openTextMode(page);
    await page.evaluate(() => window.chrisCut.seek(1.2));
    await page.evaluate(() => window.__tm().go("captions", { alone: true, back: "captions" }));
    expect(await page.evaluate(() => window.__tm().screen)).toBe("captions");
    // The preview shows the captions in the last look: high up.
    const sub = page.locator("#overlay .subtitle").filter({ visible: true }).first();
    await expect.poll(() => page.locator("#overlay .subtitle").count(), { timeout: 15_000 }).toBeGreaterThan(0);
    const stage = (await page.locator("#overlay").boundingBox())!;
    await expect.poll(async () => ((await sub.boundingBox())!.y - stage.y) / stage.height, { timeout: 15_000 }).toBeLessThan(0.5);

    // Drag it down a little: the real style moves (one undo step).
    const depth = await page.evaluate(() => (window.chrisCut.store as unknown as { past: unknown[] }).past.length);
    const b = (await sub.boundingBox())!;
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    await page.mouse.down();
    await page.mouse.move(b.x + b.width / 2 + 2, b.y + b.height / 2 + 30, { steps: 6 });
    await page.mouse.up();
    const dragged = (await project()).subtitles.style.y!;
    expect(dragged).toBeGreaterThan(LAST_Y + 3);
    expect((await project()).subtitles.items).toEqual([]);
    expect(await page.evaluate(() => (window.chrisCut.store as unknown as { past: unknown[] }).past.length)).toBe(depth + 1);
    const b2 = (await sub.boundingBox())!;
    expect(b2.y).toBeGreaterThan(b.y + 10);

    // Next: the captions are created where the preview showed them (the dragged place, not the last look's); back on the Captions tab.
    await page.locator("[data-act=journey-next]").click();
    await expect.poll(() => page.evaluate(() => window.__tm().screen)).toBe("editor");
    await expect.poll(() => page.locator("[data-act=text-tab][data-tab=captions]").getAttribute("aria-checked")).toBe("true");
    const p = await project();
    expect(p.subtitles.items.length).toBeGreaterThan(0);
    expect(p.subtitles.style.y).toBe(dragged);
    await saved();
    expect((await onDisk()).subtitles?.style?.y).toBe(dragged);
    await closeTextMode(page);
    expect(errors).toEqual([]);
  });
});

describe("Text mode is the editor (docs/AI-JOURNEY.md 24)", () => {
  const project = () => page.evaluate(() => structuredClone(window.chrisCut.store.project));
  const tab = (name: "cut" | "captions") => page.locator(`[data-act=text-tab][data-tab=${name}]`);

  it("opens on the editor even when nothing on the timeline is transcribed; no step bar", async () => {
    await closeTextMode(page);
    const before = await project();
    // Only the file with no transcript on the timeline.
    await page.evaluate(() => {
      const s = window.chrisCut.store;
      s.apply({ ...s.project, clips: s.project.clips.filter((c) => c.asset === "outra").map((c) => ({ ...c, start: 0 })) });
    });
    await openTextMode(page);
    await expect.poll(() => page.evaluate(() => window.__tm().screen)).toBe("editor");
    // The file waits in its place with "Transcribe" (not a Sources screen).
    await expect.poll(() => page.locator(".tm-screen-editor .script section.pending").count()).toBe(1);
    expect(await page.locator(".tm-steps, [data-act=journey-step]").count()).toBe(0);
    await closeTextMode(page);
    await page.evaluate((p) => window.chrisCut.store.apply(p), before);
    expect(errors).toEqual([]);
  });

  it("the tab switch moves between Cut and Captions and marks the current one; Finish on the Captions tab leaves at once", async () => {
    await openTextMode(page);
    expect(await page.locator(".te-tabs").getAttribute("role")).toBe("radiogroup");
    expect(await tab("cut").getAttribute("aria-checked")).toBe("true");
    expect(await tab("captions").getAttribute("aria-checked")).toBe("false");
    expect(await tab("cut").textContent()).toBe(t("textShell.step3"));
    expect(await tab("captions").textContent()).toBe(t("textShell.step4"));
    // The Cut tab: no footer row, no Back, one green Finish (the top bar's).
    expect(await page.locator("[data-act=journey-back]").count()).toBe(0);
    expect(await visible(".tm-foot")).toBe(false);
    expect(await page.locator("[data-act=journey-next]").count()).toBe(0);
    expect(await page.locator("[data-act=text-finish]").textContent()).toBe(t("textShell.finish"));
    await tab("captions").click();
    await expect.poll(() => tab("captions").getAttribute("aria-checked")).toBe("true");
    expect(await tab("cut").getAttribute("aria-checked")).toBe("false");
    expect(await visible(".tm-screen-editor .script-body")).toBe(false);
    expect(await page.locator("[data-act=journey-back]").count()).toBe(0);
    expect(await page.locator("[data-act=text-finish]").textContent()).toBe(t("textShell.finish"));
    await tab("cut").click();
    await expect.poll(() => tab("cut").getAttribute("aria-checked")).toBe("true");
    expect(await visible(".tm-screen-editor .script-body")).toBe(true);
    // Captions whose look was never shown: Finish still leaves at once (no detour through the look).
    if (!(await project()).subtitles.items.length) {
      await page.evaluate(() => {
        const s = window.chrisCut.store;
        s.apply({ ...s.project, subtitles: { ...s.project.subtitles, items: [{ start: 1, end: 2, text: "Uma legenda" }] } });
      });
    }
    await tab("captions").click();
    await page.locator("[data-act=text-finish]").click();
    await page.locator("#textMode").waitFor({ state: "hidden" });
    expect(await page.evaluate(() => window.__tm().screen)).toBe(null);
    expect(errors).toEqual([]);
  });

  it("an empty timeline offers Edit with AI, which closes Text mode and opens the journey", async () => {
    const before = await project();
    await page.evaluate(() => {
      const s = window.chrisCut.store;
      s.apply({ ...s.project, clips: [], subtitles: { ...s.project.subtitles, items: [] } });
    });
    await openTextMode(page);
    const go = page.locator("[data-act=text-open-journey]");
    await go.waitFor({ state: "visible" });
    expect(await go.textContent()).toBe(t("journey.title"));
    expect(await visible(".script-empty.hint")).toBe(true);
    await go.click();
    await expect.poll(() => page.evaluate(() => document.body.classList.contains("journey"))).toBe(true);
    expect(await page.evaluate(() => window.__tm().isOpen)).toBe(false);
    expect(await page.evaluate(() => document.body.classList.contains("texto"))).toBe(false);
    // Nothing written: ✕ leaves at once.
    await page.locator('[data-act="jm-leave"]').click();
    await expect.poll(() => page.evaluate(() => window.chrisCut.journey.isOpen)).toBe(false);
    await page.evaluate((p) => window.chrisCut.store.apply(p), before);
    // With clips there is no such button.
    await openTextMode(page);
    await page.locator(".script-text .w").first().waitFor({ state: "visible" });
    expect(await page.locator("[data-act=text-open-journey]").count()).toBe(0);
    await closeTextMode(page);
    expect(errors).toEqual([]);
  });
});

describe("Text mode from elsewhere: Open in Text and the desktop menu", () => {
  const project = () => page.evaluate(() => structuredClone(window.chrisCut.store.project));

  it("E4 'Open in Text' on a caption selected in Timeline mode opens the editor on its Captions tab, at that caption", async () => {
    if ((await project()).subtitles.items.length < 2) {
      await page.evaluate(() => {
        const s = window.chrisCut.store;
        const items = [0, 1, 2].map((i) => ({ start: 1 + i, end: 1.8 + i, text: `Legenda ${i + 1}` }));
        s.apply({ ...s.project, subtitles: { ...s.project.subtitles, items } });
      });
    }
    await closeTextMode(page);
    await page.evaluate(() => window.chrisCut.store.select({ kind: "subtitle", index: 1 }));
    const open = page.locator("#inspector [data-act=open-in-text]");
    await open.waitFor({ state: "visible" });
    await open.click();
    await page.locator("#textMode").waitFor({ state: "visible" });
    await expect.poll(() => page.evaluate(() => window.__tm().screen)).toBe("editor");
    await expect.poll(() => page.locator("[data-act=text-tab][data-tab=captions]").getAttribute("aria-checked")).toBe("true");
    await expect.poll(() => page.locator(".capl-row[data-index=\"1\"]").evaluate((e) => e.classList.contains("on"))).toBe(true);
    expect(await page.locator(".capl-row.on").count()).toBe(1);
    await closeTextMode(page);
    expect(errors).toEqual([]);
  });

  it("the desktop menu: Render and Export project leave Text mode first; Settings and About open over it", async () => {
    // The main window shares the project file: a late save of its view (editor.panel, after the
    // last test left Text mode) would switch the second window back to the Timeline mid-test.
    await page.goto("about:blank");
    const win = await browser.newPage({ viewport: { width: 1360, height: 900 } });
    const winErrors: string[] = [];
    win.on("pageerror", (e) => winErrors.push(e.message));
    await win.addInitScript(() => {
      localStorage.setItem("chrisCut.chatOpen", "0");
      // The desktop app's bridge, with only what the menu needs: the app's menu calls the handler.
      const w = window as unknown as { chrisDesktop: unknown; __menu?: (cmd: string) => void };
      w.chrisDesktop = { onMenu: (fn: (cmd: string) => void) => (w.__menu = fn) };
    });
    try {
      await win.goto(srv.url);
      await win.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 90_000 });
      const menu = (cmd: string) => win.evaluate((c) => (window as unknown as { __menu: (cmd: string) => void }).__menu(c), cmd);
      const textOpen = () => win.locator("#textMode").isVisible();

      // Settings and About: dialogs over Text mode, which stays open.
      for (const [cmd, sel] of [["settings", "dialog.settings"], ["about", "dialog.about"]]) {
        await openTextMode(win);
        await menu(cmd);
        await win.locator(`${sel}[open]`).waitFor();
        expect(await textOpen()).toBe(true);
        await win.keyboard.press("Escape");
        await win.locator(`${sel}[open]`).waitFor({ state: "detached" });
        expect(await textOpen()).toBe(true);
      }
      // Render and Export project belong to the Timeline mode: Text mode closes first.
      for (const [cmd, sel, close] of [["render", "dialog.renderizar", ".rd-cancel"], ["export-project", "dialog.exportar", "header button"]]) {
        await openTextMode(win);
        await menu(cmd);
        await win.locator("#textMode").waitFor({ state: "hidden" });
        await win.locator(`${sel}[open]`).waitFor();
        await win.locator(`${sel} ${close}`).first().click();
        await win.locator(`${sel}[open]`).waitFor({ state: "detached" });
      }
      expect(winErrors).toEqual([]);
    } finally {
      await win.close();
    }
  });
});
