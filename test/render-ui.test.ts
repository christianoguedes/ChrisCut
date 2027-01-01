/**
 * "Renderizar" dialog, driven in headless Chrome: opens from the top bar
 * (and Ctrl+M), picks a draft of the part between the marks with the
 * "Equilibrado" performance into a chosen file, follows the progress to the
 * finished video, remembers the choices; Ctrl+Shift+M still renders a draft
 * at once. The graphics card is faked as absent (the processor encodes).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import path from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { makeSample } from "../examples/make-sample.js";
import { setEncoderProbe } from "../src/core/gpu.js";
import { probe } from "../src/core/probe.js";
import { renderDefaults, startServer, type RunningServer } from "../src/server/server.js";
import { parseProject } from "../src/schema/project.js";
import type { JobSummary } from "../src/server/types.js";
import { freshDir } from "./helpers.js";
import { t } from "../src/i18n/index.js";
import { LOUDNESS_TARGET } from "../src/core/loudness.js";

let srv: RunningServer;
let browser: Browser;
let page: Page;
let dir: string;
/** The sample project's name: the render window suggests it for the files (never a bare "render.mp4"). */
let NAME = "";
const errors: string[] = [];

beforeAll(async () => {
  dir = await freshDir("render-ui");
  const file = await makeSample(path.join(dir, "proj"), { long: false });
  srv = await startServer({ projectFile: file, port: 0, log: false, renderHyperframes: false, encoderProbe: async () => false });
  browser = await chromium.launch({ args: ["--enable-blink-features=CanvasDrawElement"] });
  page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(() => localStorage.setItem("chrisCut.chatOpen", "0"));
  await page.goto(srv.url);
  await page.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 90_000 });
  NAME = await page.evaluate(() => window.chrisCut.store.project.name as string);
  expect(NAME.length).toBeGreaterThan(0);
});

afterAll(async () => {
  await browser?.close();
  await srv?.close();
  setEncoderProbe();
});

const dlg = () => page.locator("dialog.renderizar");
const jobs = async () => (await (await fetch(srv.url + "/api/jobs")).json()) as JobSummary[];

describe("render dialog", () => {
  it("one Render button; opens with HQ, the whole timeline and Maximum", async () => {
    expect(await page.locator("#renderDraft, #renderFinal").count()).toBe(0);
    expect(await page.locator("#render").textContent()).toBe(t("render.render"));
    await page.click("#render");
    await dlg().waitFor();
    expect(await dlg().locator('.rd-choice[data-value="hq"]').getAttribute("class")).toContain("on");
    expect(await dlg().locator('.rd-choice[data-value="max"]').getAttribute("class")).toContain("on");
    expect(await dlg().locator('.rd-part input[value="all"]').isChecked()).toBe(true);
    // "Standard volume" is on for a final render.
    expect(await dlg().locator('[data-act="rd-loudness"]').isChecked()).toBe(true);
    // No marks yet: that option is off.
    expect(await dlg().locator('.rd-part input[value="marks"]').isDisabled()).toBe(true);
    await expect.poll(() => dlg().locator(".rd-name").inputValue()).toBe(`${NAME}.mp4`);
    expect(await dlg().locator(".rd-folder").inputValue()).toBe(path.join(dir, "proj", "out"));
    expect(await dlg().locator(".rd-summary").textContent()).toBe("1080×1920·30 fps·0:04·MP4·originals·maximum");
    await dlg().locator("header .ib").click();
    await expect.poll(() => dlg().count()).toBe(0);
  });

  it("renders a draft of the marked part, Equilibrado, into a chosen file", async () => {
    await page.evaluate(() => window.chrisCut.store.setView({ in: 1, out: 3 }));
    await page.keyboard.press("Control+m");
    await dlg().waitFor();
    await dlg().locator('.rd-choice[data-value="draft"]').click();
    // The default name follows the quality.
    expect(await dlg().locator(".rd-name").inputValue()).toBe(`${NAME} - draft.mp4`);
    await dlg().locator('.rd-choice[data-value="balanced"]').click();
    await dlg().locator('.rd-part input[value="marks"]').check();
    expect(await dlg().locator('.rd-part-opt[data-value="marks"]').textContent()).toContain("0:01 → 0:03 (0:02)");
    expect(await dlg().locator(".rd-summary").textContent()).toBe("480×854·30 fps·0:02·MP4·draft·balanced");
    await dlg().locator(".rd-folder").fill(path.join(dir, "saida"));
    await dlg().locator(".rd-name").fill("meu rascunho");
    await dlg().locator(".rd-start").click();

    // Equilibrado runs at a lower priority: on a busy test machine it waits for the other files' renders.
    await dlg().locator(".rd-result.ok").waitFor({ timeout: 280_000 });
    const out = path.join(dir, "saida", "meu rascunho.mp4");
    expect(existsSync(out)).toBe(true);
    const info = await probe(out);
    expect(info.duration).toBeCloseTo(2, 1);
    expect(Math.min(info.width, info.height)).toBe(480);
    expect(await dlg().locator(".rd-path").getAttribute("title")).toBe(out);
    expect(await dlg().locator(".rd-done").textContent()).toContain("processor");
    // In a browser there is no "Mostrar na pasta": the path can be copied; the video opens in a tab.
    expect(await dlg().locator(".rd-show").count()).toBe(0);
    expect(await dlg().locator(".rd-copy").count()).toBe(1);
    const job = (await jobs()).find((j) => j.type === "render")!;
    expect(await dlg().locator(".rd-open").getAttribute("href")).toBe(`/api/jobs/${job.id}/output`);
    expect(job.result).toMatchObject({ performance: "balanced", encoder: "libx264", output: out });
    // The jobs list shows it too.
    await page.locator("#jobs .job.done", { hasText: t("main.jobDraft") }).waitFor();
    await dlg().locator(".rd-cancel").click();
    await expect.poll(() => dlg().count()).toBe(0);
  }, 300_000);

  it("remembers the last choices", async () => {
    await page.click("#render");
    await dlg().waitFor();
    expect(await dlg().locator('.rd-choice[data-value="draft"]').getAttribute("class")).toContain("on");
    expect(await dlg().locator('.rd-choice[data-value="balanced"]').getAttribute("class")).toContain("on");
    expect(await dlg().locator('.rd-part input[value="marks"]').isChecked()).toBe(true);
    await page.keyboard.press("Escape");
    await expect.poll(() => dlg().count()).toBe(0);
  });

  it("Advanced: closed and 'as the project'; WebM, 480p, 24 fps rename the file and really render; drafts lock it", async () => {
    await page.click("#render");
    await dlg().waitFor();
    await dlg().locator('.rd-choice[data-value="hq"]').click();
    const adv = dlg().locator(".rd-adv");
    expect(await adv.getAttribute("open")).toBeNull();
    expect(await adv.locator(".rd-adv-line").textContent()).toBe(t("render.asProject"));
    await adv.locator("summary").click();
    await adv.locator(".rd-format").selectOption("webm");
    await adv.locator(".rd-res").selectOption("480");
    await adv.locator(".rd-fps").selectOption("24");
    await adv.locator(".rd-abr").selectOption("128");
    expect(await dlg().locator(".rd-name").inputValue()).toBe(`${NAME}.webm`);
    expect(await adv.locator(".rd-adv-line").textContent()).toBe(`${t("render.fmt_webm")} · 480p · 24 fps · 128 kbps`);
    expect(await dlg().locator(".rd-summary").textContent()).toBe("480×854·24 fps·0:02·WEBM·originals·balanced");
    // ProRes has no bitrate choices.
    await adv.locator(".rd-format").selectOption("prores");
    expect(await adv.locator(".rd-vbr").isDisabled()).toBe(true);
    expect(await dlg().locator(".rd-name").inputValue()).toBe(`${NAME}.mov`);
    await adv.locator(".rd-format").selectOption("webm");
    await dlg().locator(".rd-start").click();
    await dlg().locator(".rd-result.ok").waitFor({ timeout: 280_000 });
    const out = path.join(dir, "proj", "out", `${NAME}.webm`);
    const info = await probe(out);
    expect([Math.min(info.width, info.height), info.fps]).toEqual([480, 24]);
    // "Standard volume" was on: the render says what the finished sound measures, and the window shows it.
    const made = (await jobs()).find((j) => j.type === "render" && j.status === "done" && (j.result as { output?: string }).output === out)!.result as { loudness?: { target: number; final: number | null } };
    expect(made.loudness?.target).toBe(LOUDNESS_TARGET);
    if (made.loudness!.final !== null) {
      expect(Math.abs(made.loudness!.final - LOUDNESS_TARGET)).toBeLessThan(1.5);
      expect(await dlg().locator(".rd-loud-badge").textContent()).toContain("LUFS");
    }
    // Drafts use fixed settings: Advanced is locked, the name goes back to .mp4.
    await dlg().locator('.rd-choice[data-value="draft"]').click();
    expect(await adv.getAttribute("class")).toContain("off");
    expect(await adv.locator(".rd-format").isDisabled()).toBe(true);
    expect(await dlg().locator(".rd-name").inputValue()).toBe(`${NAME} - draft.mp4`);
    // A draft keeps the volume as edited: the switch is off and locked, and comes back with HQ.
    expect(await dlg().locator('[data-act="rd-loudness"]').isDisabled()).toBe(true);
    expect(await dlg().locator('[data-act="rd-loudness"]').isChecked()).toBe(false);
    // Back to HQ: the choices are kept; "back to the project's settings" clears them.
    await dlg().locator('.rd-choice[data-value="hq"]').click();
    expect(await dlg().locator(".rd-name").inputValue()).toBe(`${NAME}.webm`);
    expect(await dlg().locator('[data-act="rd-loudness"]').isChecked()).toBe(true);
    await adv.locator('[data-act="adv-reset"]').click();
    expect(await adv.locator(".rd-adv-line").textContent()).toBe(t("render.asProject"));
    expect(await dlg().locator(".rd-name").inputValue()).toBe(`${NAME}.mp4`);
    await page.keyboard.press("Escape");
    await expect.poll(() => dlg().count()).toBe(0);
  }, 300_000);

  it("Ctrl+Shift+M still renders a draft at once (no dialog)", async () => {
    const before = (await jobs()).filter((j) => j.type === "render").length;
    await page.locator("#timeline").click({ position: { x: 5, y: 5 } }).catch(() => {});
    await page.keyboard.press("Control+Shift+M");
    await expect.poll(async () => (await jobs()).filter((j) => j.type === "render").length).toBe(before + 1);
    expect(await dlg().count()).toBe(0);
    const job = (await jobs()).filter((j) => j.type === "render").at(-1)!;
    expect(job.label).toBe("render (draft)");
    await expect.poll(async () => (await jobs()).find((j) => j.id === job.id)?.status, { timeout: 280_000 }).toBe("done");
    expect((await jobs()).find((j) => j.id === job.id)!.result).toMatchObject({ performance: "balanced" });
  }, 300_000);

  it("the API refuses an unknown performance mode", async () => {
    const r = await fetch(srv.url + "/api/render", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ draft: true, performance: "turbo" }) });
    expect(r.status).toBe(400);
    const d = await (await fetch(srv.url + "/api/render/defaults")).json();
    expect(d).toMatchObject({ final: path.join(dir, "proj", "out", `${NAME}.mp4`), draft: path.join(dir, "proj", "out", `${NAME} - draft.mp4`), sep: path.sep });
  });

  it("the suggested names: the project's own output when it chose one; a name that is no file name falls back", async () => {
    const p = parseProject(await (await fetch(srv.url + "/api/project")).json().then((x: { project?: unknown }) => x.project ?? x));
    expect(renderDefaults("/x", { ...p, name: "Trip: day 1/2?" })).toMatchObject({ final: path.resolve("/x", "out", "Trip_ day 1_2_.mp4"), draft: path.resolve("/x", "out", "Trip_ day 1_2_ - draft.mp4") });
    expect(renderDefaults("/x", { ...p, name: "  " })).toMatchObject({ final: path.resolve("/x", "out", "render.mp4"), draft: path.resolve("/x", "out", "draft.mp4") });
    expect(renderDefaults("/x", { ...p, render: { ...p.render, output: "final/cut.mov" } }).final).toBe(path.resolve("/x", "final", "cut.mov"));
  });

  it("no errors in the page", () => {
    expect(errors).toEqual([]);
  });
});
