/**
 * "Sobre o ChrisCut" in headless Chrome: opens from the top bar, shows the
 * author, the repository link and the license list, and filters it.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import path from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { makeSample } from "../examples/make-sample.js";
import { generate } from "../scripts/licenses.mjs";
import { startServer, type RunningServer } from "../src/server/server.js";
import { freshDir } from "./helpers.js";
import { t } from "../src/i18n/index.js";

let srv: RunningServer;
let browser: Browser;
let page: Page;
const errors: string[] = [];

beforeAll(async () => {
  const dir = await freshDir("about-ui");
  const out = path.join(dir, "licencas");
  generate({ outDir: out });
  const file = await makeSample(path.join(dir, "projeto"), { long: false });
  srv = await startServer({ projectFile: file, port: 0, log: false, aboutDir: out });
  browser = await chromium.launch({ args: ["--enable-blink-features=CanvasDrawElement"] });
  page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(srv.url);
  await page.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 90_000 });
});

afterAll(async () => {
  await browser?.close();
  await srv?.close();
});

describe("about dialog", () => {
  it("opens from the top bar with the author, repository and licenses", async () => {
    await page.click("#about");
    const dlg = page.locator("dialog.about");
    await dlg.waitFor();
    expect(await dlg.locator("h2").textContent()).toBe(t("desktop.mAbout"));
    expect(await dlg.locator(".about-author").textContent()).toBe("Christiano Guedes");
    const repo = dlg.locator("a.about-repo");
    expect(await repo.getAttribute("href")).toBe("https://github.com/christianoguedes/ChrisCut");
    expect(await repo.getAttribute("target")).toBe("_blank");
    const license = dlg.locator("a.about-license");
    expect(await license.textContent()).toBe("Apache-2.0");
    expect(await license.getAttribute("href")).toBe("https://github.com/christianoguedes/ChrisCut/blob/main/LICENSE");
    expect(await dlg.locator(".about-version").textContent()).toMatch(/^version \d+\.\d+\.\d+$/);

    // License list: bundled components and npm packages, filtered by the search box.
    const express = dlg.locator(".about-lic", { has: page.locator("a", { hasText: /^express$/ }) });
    await express.waitFor();
    expect(await express.locator(".about-lic-type").textContent()).toBe("MIT");
    expect(await dlg.locator(".about-lic", { hasText: "FFmpeg" }).count()).toBe(1);
    await dlg.locator('input[type="search"]').fill("apache");
    expect(await express.isVisible()).toBe(false);
    expect(await dlg.locator('.about-lic[data-search^="hyperframes "]').first().isVisible()).toBe(true);
    expect(await dlg.locator(".about-group h4").first().textContent()).toMatch(/^Bundled components\d+ of \d+$/);
    expect(await dlg.locator('a[href="/api/about/notices"]').count()).toBe(1);
    // The app's own terms, next to the licenses.
    const terms = dlg.locator('a[href="/api/about/terms"]');
    expect(await terms.textContent()).toBe(t("about.terms"));
    expect(await terms.getAttribute("target")).toBe("_blank");
    if (process.env.ABOUT_SHOT) await dlg.screenshot({ path: process.env.ABOUT_SHOT });

    // Esc clears the search first, then closes.
    await page.keyboard.press("Escape");
    expect(await dlg.locator('input[type="search"]').inputValue()).toBe("");
    await page.keyboard.press("Escape");
    await page.locator("dialog.about").waitFor({ state: "detached", timeout: 10_000 });
    expect(errors).toEqual([]);
  });

  it("opens from the settings footer", async () => {
    await page.click("#settings");
    await page.locator("dialog.settings .set-foot button").click();
    await page.locator("dialog.about").waitFor();
    expect(await page.locator("dialog.settings").count()).toBe(0);
    await page.keyboard.press("Escape");
  });
});
