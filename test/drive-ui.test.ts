/**
 * Google Drive in the UI (headless Chrome, browser mode) against the fake
 * Google: connect from Configurações (the consent page is simulated), export
 * to a new folder in Drive, open a project from Drive, and a Google Picker
 * choice that the app cannot read (simulated "picked" callback).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { makeSample } from "../examples/make-sample.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import { UserSettings } from "../src/server/settings.js";
import { FakeGoogle } from "./fake-google.js";
import { freshDir } from "./helpers.js";
import { t } from "../src/i18n/index.js";
import { APP_RELEASES_URL } from "../src/schema/doc-version.js";

const ROOT = path.resolve(import.meta.dirname, "..");
let srv: RunningServer;
let browser: Browser;
let page: Page;
let dir: string;
let fake: FakeGoogle;

beforeAll(async () => {
  dir = await freshDir("drive-ui");
  const projDir = path.join(dir, "projeto");
  await mkdir(projDir, { recursive: true });
  const file = await makeSample(projDir, { long: false });
  fake = new FakeGoogle();
  const settings = await new UserSettings(path.join(dir, "config", "settings.json")).load();
  await settings.update({ googleClientId: fake.clientId, googleAppId: "123456789" });
  await settings.setGoogleSecrets({ clientSecret: fake.clientSecret, pickerApiKey: "chave-picker" });
  srv = await startServer({
    projectFile: file,
    port: 0,
    log: false,
    settings,
    googleFetch: fake.fetch as never,
    drive: { chunkSize: 256 * 1024, backoffMs: 1, importDir: path.join(dir, "importados"), buildConfigFiles: [] },
  });
  browser = await chromium.launch({ args: ["--enable-blink-features=CanvasDrawElement"] });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  // Nothing reaches Google: the consent page and the Picker script are stubbed.
  await context.route("https://accounts.google.com/**", (r) => r.fulfill({ contentType: "text/html", body: "<p>consentimento (falso)</p>" }));
  await context.route("https://apis.google.com/**", (r) => r.fulfill({ contentType: "text/javascript", body: "" }));
  page = await context.newPage();
  await page.goto(srv.url);
  await page.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 90_000 });
});

// A failed test (or its retry) must not leave a dialog open over the next one.
beforeEach(async () => {
  await page?.evaluate(() => document.querySelectorAll<HTMLDialogElement>("dialog[open]").forEach((d) => d.close()));
});

afterAll(async () => {
  await browser?.close();
  await srv?.close();
});

describe("Google Drive UI", () => {
  it("with the installer's own OAuth client, Settings shows only the account, its folder and connect/disconnect", async () => {
    await page.route("**/api/drive/status", (r) =>
      r.fulfill({ contentType: "application/json", body: JSON.stringify({ configured: true, connected: true, email: "eu@exemplo.com", source: "build", picker: true, pending: false }) }),
    );
    try {
      await page.click("#settings");
      const dlg = page.locator("dialog.settings");
      await dlg.locator(".drive-disconnect").waitFor();
      expect(await dlg.locator(".drive-client-id").isVisible()).toBe(false);
      expect(await dlg.locator(".drive-srow").first().isVisible()).toBe(false);
      expect(await dlg.locator(".drive-acct").textContent()).toContain("eu@exemplo.com");
      expect(await dlg.locator(".drive-folder-info").textContent()).toBe(`${t("drive.myDrive")} › ChrisCut`);
      await dlg.locator("header .ib[aria-label=Close]").click();
    } finally {
      await page.unroute("**/api/drive/status");
    }
  });

  it("connects from Settings", async () => {
    await page.click("#settings");
    const dlg = page.locator("dialog.settings");
    const connect = dlg.locator(".drive-connect");
    await connect.waitFor();
    expect(await dlg.locator(".drive-client-id").inputValue()).toBe(fake.clientId);
    const popup = page.waitForEvent("popup");
    await connect.click();
    const consent = await popup;
    await consent.waitForURL(/accounts\.google\.com/);
    // What Google does after the user agrees: redirect to the app's loopback listener.
    const r = await fetch(fake.authorize(consent.url()));
    expect(r.status).toBe(200);
    await consent.close();
    await expect.poll(() => dlg.locator(".drive-acct").textContent(), { timeout: 10_000 }).toContain(`Connected as ${fake.email}`);
    await dlg.locator("header .ib[aria-label=Close]").click();
  });

  it("exports to a new folder in Drive", async () => {
    await page.click("#exportProject");
    const dlg = page.locator("dialog.exportar");
    await dlg.locator('input[data-group="video"]').waitFor();
    await dlg.locator(".drive-tab").click();
    await expect.poll(() => dlg.locator(".drive-folder-label").inputValue()).toBe("ChrisCut");
    expect(await dlg.locator(".ex-dest").isVisible()).toBe(false);
    await dlg.locator(".drive-choose").click();
    const browserDlg = page.locator("dialog.drive-browser");
    await browserDlg.locator(".drive-crumbs").getByText("ChrisCut").waitFor();
    page.once("dialog", (d) => void d.accept("Entregas"));
    await browserDlg.locator(".drive-new").click();
    await expect.poll(() => browserDlg.locator(".drive-crumbs").textContent()).toBe("ChrisCut›Entregas");
    await browserDlg.locator(".fs-foot .btn.primary").click();
    await expect.poll(() => dlg.locator(".drive-folder-label").inputValue()).toBe("ChrisCut › Entregas");
    await dlg.locator(".ex-folder").fill("Para o cliente");
    await dlg.locator("footer .btn.primary").click();
    await dlg.locator(".drive-result").waitFor({ timeout: 100_000 }).catch(async (e: Error) => {
      // Say what the app was doing: the test's own timeout would only name the test.
      const jobs = await (await fetch(`${srv.url}/api/jobs`)).text();
      throw new Error(`${e.message}\njobs: ${jobs}\ndialog: ${await dlg.innerText()}`);
    });
    expect(await dlg.locator(".drive-result").textContent()).toContain("Sent to Google Drive: Para o cliente");
    const entregas = [...fake.files.values()].find((f) => f.name === "Entregas")!;
    const sent = fake.childrenOf(entregas.id);
    expect(sent.map((f) => f.name)).toEqual(["Para o cliente"]);
    expect(fake.childrenOf(sent[0].id).map((f) => f.name)).toContain("Exemplo.chris");
    await dlg.locator("footer .btn", { hasText: t("common.close") }).click();
  });

  it("a Picker choice the app cannot read explains the .zip", async () => {
    const hand = fake.add({ name: "Enviado à mão" });
    fake.add({ name: "project.json", mimeType: "application/json", parents: [hand.id], data: Buffer.from("{}"), visible: false });
    await page.click("#driveImport");
    const dlg = page.locator("dialog.drive-import");
    await dlg.locator(".drive-project").first().waitFor();
    const popup = page.waitForEvent("popup");
    await dlg.locator(".drive-pick").click();
    const picker = await popup;
    await picker.waitForURL(/\/drive-picker\?session=/);
    const session = new URL(picker.url()).searchParams.get("session")!;
    // What the Picker page posts when the user picks the folder.
    await fetch(`${srv.url}/api/drive/picker/${session}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ docs: [{ id: hand.id, name: hand.name, mimeType: hand.mimeType }] }),
    });
    await dlg.locator(".tr-error").waitFor({ timeout: 10_000 });
    expect(await dlg.locator(".tr-error").textContent()).toMatch(/\.zip/);
    await picker.close();
    await dlg.locator("footer .btn", { hasText: t("common.back") }).click();
    await dlg.locator(".drive-project").first().waitFor();
    await dlg.locator("header .ib[aria-label=Close]").click();
    await expect.poll(() => page.locator("dialog.drive-import").count()).toBe(0);
  });

  it("a project from a newer ChrisCut is not opened: the message offers the update", async () => {
    // A folder the app made (inside its ChrisCut folder) holding a project of a future format version.
    const entregas = [...fake.files.values()].find((f) => f.name === "Entregas")!;
    const future = fake.add({ name: "Do futuro", parents: [entregas.parents[0]] });
    fake.add({ name: "Futuro.chris", mimeType: "application/json", parents: [future.id], data: Buffer.from(JSON.stringify({ version: "999.0.0", newThing: true })) });
    await page.click("#driveImport");
    const dlg = page.locator("dialog.drive-import");
    await dlg.locator(".drive-project", { hasText: "Do futuro" }).click();
    await dlg.locator(".drive-go").click();
    const link = dlg.locator(".update-required a.update-app");
    await link.waitFor({ timeout: 20_000 });
    expect(await link.getAttribute("href")).toBe(APP_RELEASES_URL);
    expect(await dlg.locator(".update-required").textContent()).toContain("999.0.0");
    // Nothing was opened: the editor still has its project.
    const snap = (await (await fetch(`${srv.url}/api/project`)).json()) as { file: string };
    expect(snap.file).not.toContain("Do futuro");
    await dlg.locator("header .ib[aria-label=Close]").click();
    await expect.poll(() => page.locator("dialog.drive-import").count()).toBe(0);
  });

  it("opens a project from Drive", async () => {
    await page.click("#driveImport");
    const dlg = page.locator("dialog.drive-import");
    await dlg.locator(".drive-project", { hasText: "Para o cliente" }).click();
    const dest = dlg.locator(".drive-dest");
    await expect.poll(() => dest.inputValue()).toBe(path.join(dir, "importados", "Para o cliente"));
    await Promise.all([page.waitForEvent("load", { timeout: 60_000 }), dlg.locator(".drive-go").click()]);
    await page.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 90_000 });
    const snap = (await (await fetch(`${srv.url}/api/project`)).json()) as { file: string };
    expect(snap.file).toBe(path.join(dir, "importados", "Para o cliente", "Exemplo.chris"));
  });
});
