/**
 * "Exportar projeto" dialog, driven in headless Chrome: opens it from the top
 * bar, toggles what to take, switches to trimmed media exported as a .zip,
 * runs the export into test/.tmp and checks the unzipped project opens.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { copyFile, mkdir, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { makeSample } from "../examples/make-sample.js";
import { loadProject } from "../src/core/project-io.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import { freshDir } from "./helpers.js";
import type { JobSummary } from "../src/server/types.js";
import { t } from "../src/i18n/index.js";

const ROOT = path.resolve(import.meta.dirname, "..");
let srv: RunningServer;
let browser: Browser;
let page: Page;
let dir: string;

beforeAll(async () => {
  dir = await freshDir("export-ui");
  const projDir = path.join(dir, "projeto");
  await mkdir(projDir, { recursive: true });
  const file = await makeSample(projDir, { long: false });
  await mkdir(path.join(projDir, "out"), { recursive: true });
  await copyFile(path.join(projDir, "media", "broll.mp4"), path.join(projDir, "out", "render.mp4"));
  await writeFile(path.join(projDir, "memoria.md"), "# Memória do projeto\n");
  srv = await startServer({ projectFile: file, port: 0, log: false });
  browser = await chromium.launch({ args: ["--enable-blink-features=CanvasDrawElement"] });
  page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
  await page.goto(srv.url);
  await page.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 90_000 });
});

afterAll(async () => {
  await browser?.close();
  await srv?.close();
});

describe("export dialog", () => {
  it("chooses what to take, trims, zips and exports", async () => {
    await page.click("#exportProject");
    const dlg = page.locator("dialog.exportar");
    await dlg.locator('input[data-group="video"]').waitFor();
    await expect.poll(() => dlg.locator(".ex-dest").inputValue()).toBe(dir);
    expect(await dlg.locator(".ex-folder").inputValue()).toBe(t("exportSrv.name", { name: "Exemplo" }));
    // Empty groups are only listed in one line; the single render is a plain row, unchecked
    // (exported videos start out of the copy; every other group starts in).
    expect(await dlg.locator('input[data-group="hyperframes"]').count()).toBe(0);
    expect(await dlg.locator(".ex-empty").textContent()).toContain(t("exportPlan.hyperframes"));
    expect(await dlg.locator('input[data-group="renders"]').isChecked()).toBe(false);
    expect(await dlg.locator('.ex-group input[data-group]:not([data-group="renders"]):not(:checked)').count()).toBe(0);
    // Whole files is the default; the other modes sit under "Mais opções", closed.
    expect(await dlg.locator('input[value="copy"]').isChecked()).toBe(true);
    expect(await dlg.locator(".ex-more").getAttribute("open")).toBeNull();

    if (process.env.EXPORT_SHOT) await dlg.screenshot({ path: process.env.EXPORT_SHOT });

    // "Select all" clears and selects every group.
    const all = dlg.locator(".ex-all-box");
    expect(await all.isChecked()).toBe(false);
    await all.check();
    await expect.poll(() => dlg.locator(".ex-group input:not(:checked)").count()).toBe(0);
    await all.uncheck();
    await expect.poll(() => dlg.locator(".ex-group input:checked").count()).toBe(0);
    await all.check();
    await expect.poll(() => dlg.locator(".ex-group input:not(:checked)").count()).toBe(0);

    // Leaving the images out warns that the logo keeps its original path.
    await dlg.locator('input[data-group="image"]').uncheck();
    await expect.poll(() => dlg.locator(".ex-warnings").textContent()).toMatch(/Images won't be taken/);
    await dlg.locator('input[data-group="image"]').check();
    await expect.poll(() => dlg.locator(".ex-warnings").textContent()).toBe("");

    // Trimmed media (estimated sizes) with a 0.5 s margin, exported as a .zip.
    await dlg.locator(".ex-more summary").click();
    await dlg.locator('input[value="trim"]').check();
    await dlg.locator(".ex-margin").fill("0.5");
    const zip = dlg.locator(".ex-zip input");
    expect(await zip.isChecked()).toBe(false);
    expect(await dlg.locator(".ex-zip").textContent()).toContain("Export as .zip");
    expect(await dlg.locator(".ex-folder-label").textContent()).toBe(t("export.folderName"));
    await zip.check();
    expect(await dlg.locator(".ex-folder-label").textContent()).toBe(t("export.fileName"));
    await expect.poll(() => dlg.locator(".ex-total").textContent()).toMatch(/^~.*in a \.zip$/);
    await page.waitForTimeout(400); // the margin is debounced
    await dlg.screenshot({ path: path.join(dir, "dialog.png") });
    await page.screenshot({ path: path.join(dir, "page.png") });

    await dlg.locator(".ex-dest").fill(path.join(dir, "destino"));
    await dlg.locator(".ex-folder").fill("Minha exportação");
    await dlg.locator("footer .btn.primary").click();
    await dlg.locator(".ex-result.ok").waitFor({ timeout: 60_000 });
    await dlg.screenshot({ path: path.join(dir, "dialog-pronto.png") });

    // Only the .zip is left in the destination; the result shows its path.
    const zipFile = path.join(dir, "destino", "Minha exportação.zip");
    expect(await dlg.locator(".ex-path").first().inputValue()).toBe(zipFile);
    expect(await readdir(path.join(dir, "destino"))).toEqual(["Minha exportação.zip"]);
    const unzipped = path.join(dir, "unzipped");
    // Python's zipfile honors the UTF-8 name flag; Debian's unzip ignores it under C.UTF-8 (the CI locale).
    execFileSync("python3", ["-I", "-c", "import sys, zipfile; zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])", zipFile, unzipped]);
    const out = path.join(unzipped, "Minha exportação");
    expect(existsSync(path.join(out, "renders", "render.mp4"))).toBe(true);
    const lp = await loadProject(path.join(out, "Exemplo.chris"));
    expect(lp.project.assets.find((a) => a.id === "bruto")!.path).toBe("media/bruto_trecho.mp4");
    expect(lp.project.clips.find((c) => c.id === "c3")).toMatchObject({ in: 0.5, out: 2.5 });

    // The job also shows in the jobs list; closing the dialog leaves the editor as it was.
    await page.locator(".job", { hasText: t("export.title") }).waitFor();
    await dlg.locator("footer .btn", { hasText: t("common.close") }).click();
    await expect.poll(() => page.locator("dialog.exportar").count()).toBe(0);
  });

  it("an export that ends before the page learns its id still shows its result", async () => {
    // The answer to the request is held until the job is over on the server: its events reach the page
    // first, while the dialog does not know the job yet (a small export takes milliseconds).
    await page.route("**/api/export", async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      const r = await route.fetch();
      const job = (await r.json()) as JobSummary;
      await expect.poll(async () => ((await (await fetch(`${srv.url}/api/jobs/${job.id}`)).json()) as JobSummary).status, { timeout: 60_000 }).toBe("done");
      await new Promise((ok) => setTimeout(ok, 300)); // its last event has gone to the page
      await route.fulfill({ status: r.status(), contentType: "application/json", body: JSON.stringify(job) });
    });
    try {
      await page.click("#exportProject");
      const dlg = page.locator("dialog.exportar");
      await dlg.locator('input[data-group="video"]').waitFor();
      await dlg.locator(".ex-dest").fill(path.join(dir, "rapida"));
      await dlg.locator(".ex-folder").fill("Rápida");
      await dlg.locator("footer .btn.primary").click();
      await dlg.locator(".ex-result.ok").waitFor({ timeout: 30_000 });
      await dlg.locator("footer .btn", { hasText: t("common.close") }).click();
    } finally {
      await page.unroute("**/api/export");
    }
  });
});
