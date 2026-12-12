/**
 * User settings (⚙): the AI assistants' cards (Claude: account or API key; the
 * key is tried, saved apart and never sent back), default model and effort (used by the chat),
 * recursos folder, preview quality and the graphics card or processor for
 * encoding (with a fake GPU). The key check and Claude Code are
 * faked: no call to the real API or CLI.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { makeSample } from "../examples/make-sample.js";
import { getProxyShortSide } from "../src/core/proxy.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import { UserSettings } from "../src/server/settings.js";
import type { AccelerationView, SettingsView } from "../src/server/types.js";
import { chooseEncoder, getAcceleration, setAcceleration, setEncoderProbe } from "../src/core/gpu.js";
import { fakeAgent } from "./fake-agent.js";
import { freshDir } from "./helpers.js";
import { t } from "../src/i18n/index.js";

const ROOT = path.resolve(import.meta.dirname, "..");
const GOOD = "sk-ant-test-0000000000wxyz";

let dir: string;
let srv: RunningServer;
let settings: UserSettings;
let browser: Browser;
let page: Page;
const agent = fakeAgent();
const errors: string[] = [];
let loginState = { loggedIn: false } as { loggedIn: boolean; email?: string };

beforeAll(async () => {
  dir = await freshDir("settings");
  const file = await makeSample(path.join(dir, "proj"), { long: false });
  settings = await new UserSettings(path.join(dir, "user", "settings.json")).load();
  srv = await startServer({
    projectFile: file,
    port: 0,
    log: false,
    settings,
    agentQuery: agent.query,
    agentAuthStatus: async () => loginState,
    encoderProbe: async (e) => e === "h264_nvenc",
    // Remotion "installs" an empty package set (no download).
    remotionKit: { packages: [], version: "0.0.0-test", skills: null },
    keyCheck: async (key) => {
      if (key !== GOOD) throw new Error("Chave inválida.");
    },
  });
  browser = await chromium.launch({ args: ["--enable-blink-features=CanvasDrawElement"] });
  page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("dialog", (d) => void d.accept());
  await page.addInitScript(() => localStorage.setItem("chrisCut.chatOpen", "0"));
  await page.goto(srv.url);
  await page.waitForFunction(() => window.chrisCut?.state().clips > 0);
});

afterAll(async () => {
  await browser?.close();
  await srv?.close();
  setEncoderProbe();
  setAcceleration("gpu");
});

describe("settings", () => {
  it("starts with defaults and no key", async () => {
    const s = (await (await fetch(srv.url + "/api/settings")).json()) as SettingsView;
    expect(s).toMatchObject({ model: "claude-sonnet-5-5", effort: "medium", proxySize: 720, acceleration: "gpu", apiKey: { source: "none" }, agentAuth: "subscription" });
    expect(getProxyShortSide()).toBe(720);
  });

  it("AI assistants › Claude: shows the account state; the key field on demand", async () => {
    await page.click("#settings");
    const claude = page.locator('dialog.settings .ag-card[data-agent="claude"]');
    await expect.poll(() => claude.textContent()).toContain(t("agents.needAuth"));
    expect(await page.locator("dialog.settings .ag-card").count()).toBe(4);
    expect(await claude.locator("input[type=password]").count()).toBe(0);
    await claude.locator('[data-act="key"]').click();
    await expect.poll(() => claude.locator("input[type=password]").isVisible()).toBe(true);
  });

  it("a wrong key is reported; a good one is saved apart and never sent back", async () => {
    const claude = page.locator('dialog.settings .ag-card[data-agent="claude"]');
    await claude.locator("input[type=password]").fill("sk-ant-errada");
    await claude.locator(`button:has-text('${t("common.save")}')`).click();
    await expect.poll(() => page.locator(".set-status").textContent()).toContain("Chave inválida");
    expect(settings.apiKey).toBeNull();
    await claude.locator("input[type=password]").fill(GOOD);
    await claude.locator(`button:has-text('${t("common.save")}')`).click();
    await expect.poll(() => page.locator(".set-status").textContent()).toContain(t("agents.keySaved"));
    await expect.poll(() => claude.textContent()).toContain(t("agents.connected", { via: t("agentsSrv.viaApiKey") }));
    // Saving the key also switches Claude Code to it.
    await expect.poll(() => page.locator("dialog.settings select.set-auth").inputValue()).toBe("apiKey");
    const body = await (await fetch(srv.url + "/api/settings")).text();
    expect(body).not.toContain(GOOD);
    expect(await (await fetch(srv.url + "/api/agents")).text()).not.toContain(GOOD);
    expect(await readFile(settings.file, "utf8")).not.toContain(GOOD);
    expect(await readFile(path.join(dir, "user", "anthropic-key"), "utf8")).toBe(GOOD);
  });

  it("default model and effort go to the settings file and to the chat", async () => {
    await page.selectOption("dialog.settings select.set-model", "claude-sonnet-5-5");
    await expect.poll(() => page.locator(".set-status").textContent()).toContain("Default model saved");
    await page.selectOption("dialog.settings select.set-effort", "high");
    await expect.poll(async () => JSON.parse(await readFile(settings.file, "utf8"))).toMatchObject({ model: "claude-sonnet-5-5", effort: "high" });
    // The file is written before the open conversation is reconfigured: wait for the chat itself.
    await expect.poll(async () => (await (await fetch(srv.url + "/api/chat")).json()) as { model: string; effort: string }).toMatchObject({ model: "claude-sonnet-5-5", effort: "high" });
    await fetch(srv.url + "/api/chat", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "oi", context: {} }) });
    await expect.poll(() => agent.calls.length).toBeGreaterThan(0);
    expect(agent.calls[0].options).toMatchObject({ model: "claude-sonnet-5-5", effort: "high" });
    // With "Chave da API", Claude Code gets the saved key.
    expect(agent.calls[0].options.env?.ANTHROPIC_API_KEY).toBe(GOOD);
  });

  it("recursos folder and preview quality", async () => {
    const rec = path.join(dir, "MeusRecursos");
    await page.fill("dialog.settings .set-row input[type=text]:not(.set-font)", rec);
    await page.locator("dialog.settings .set-row input[type=text]:not(.set-font)").press("Enter");
    await page.locator("dialog.settings .set-row input[type=text]:not(.set-font)").blur();
    await expect.poll(async () => ((await (await fetch(srv.url + "/api/settings")).json()) as SettingsView).recursosDir).toBe(rec);
    await fetch(srv.url + "/api/recursos"); // the category folders are created when listed
    expect(existsSync(path.join(rec, "Logos"))).toBe(true);
    await page.selectOption("dialog.settings select.set-proxy", "480");
    await expect.poll(() => getProxyShortSide()).toBe(480);
    const s = (await (await fetch(srv.url + "/api/settings")).json()) as SettingsView;
    expect(s).toMatchObject({ recursosDir: rec, recursosDirIsDefault: false, proxySize: 480 });
    // Animations in the preview: wait for their video (slower computers).
    expect(s.animationPreview).toBe("live");
    await page.selectOption("dialog.settings select.set-anim-preview", "wait");
    await expect.poll(async () => ((await (await fetch(srv.url + "/api/settings")).json()) as SettingsView).animationPreview).toBe("wait");
    await expect.poll(() => page.evaluate(() => window.chrisCut.engine.waitForVideo)).toBe(true);
    // Default caption font for new projects: any font name (the list comes from the system).
    await page.fill("dialog.settings input.set-font", "Georgia");
    await page.locator("dialog.settings input.set-font").press("Enter");
    await expect.poll(async () => ((await (await fetch(srv.url + "/api/settings")).json()) as SettingsView).captionFont).toBe("Georgia");
  });

  it("layout: a menu of sections beside one scrolling page", async () => {
    const nav = page.locator("dialog.settings .set-nav-item[data-sec]");
    expect(await nav.allTextContents()).toEqual([t("settings.general"), t("render.performance"), t("settings.assistants"), t("settings.memories"), t("settings.transcription"), t("remotion.section"), "Google Drive"]);
    expect(await page.locator("dialog.settings .set-nav-about").textContent()).toBe(t("desktop.mAbout"));
    await page.click('dialog.settings .set-nav-item[data-sec="drive"]');
    await expect.poll(() => page.locator('dialog.settings .set-nav-item.on').getAttribute("data-sec")).toBe("drive");
    await expect.poll(() => page.locator("#set-drive").isVisible()).toBe(true);
    await page.click('dialog.settings .set-nav-item[data-sec="desempenho"]');
    await expect.poll(() => page.locator('dialog.settings .set-nav-item.on').getAttribute("data-sec")).toBe("desempenho");
  });

  it("Animações Remotion: install only after choosing a license and accepting its terms; the key is a secret", async () => {
    await page.click('dialog.settings .set-nav-item[data-sec="remotion"]');
    const sec = page.locator('dialog.settings [data-sec="remotion"].set-sec');
    await expect.poll(() => sec.locator(".rm-state").textContent()).toBe(t("remotion.stateNone"));
    const install = sec.locator(".rm-install");
    expect(await install.isDisabled()).toBe(true);
    expect(await sec.locator(".rm-key").isHidden()).toBe(true);
    await sec.locator('input[value="company"]').check();
    expect(await sec.locator(".rm-key").isVisible()).toBe(true);
    await sec.locator(".rm-accept").check();
    expect(await install.isDisabled()).toBe(true); // no key yet
    await sec.locator(".rm-key").fill("rm-key-123");
    expect(await install.isDisabled()).toBe(false);
    expect(await sec.locator(".rm-terms, a[href='https://www.remotion.dev/license']").count()).toBe(1);
    await install.click();
    await expect.poll(() => sec.locator(".rm-state").textContent()).toBe(t("remotion.stateInstalled", { version: "0.0.0-test", license: t("remotion.licCompany") }));
    expect(settings.remotionLicense).toEqual({ kind: "company", key: "rm-key-123" });
    expect(await readFile(path.join(dir, "user", "settings.json"), "utf8").catch(() => "")).not.toContain("rm-key-123");
    expect(JSON.stringify(await (await fetch(srv.url + "/api/remotion")).json())).not.toContain("rm-key-123");
    // Switching to the free license.
    await sec.locator('input[value="free"]').check();
    await sec.locator(".rm-save").click();
    await expect.poll(() => settings.remotionLicense?.kind).toBe("free");
    await page.click('dialog.settings .set-nav-item[data-sec="desempenho"]');
  });

  it("Desempenho: graphics card (what was found) or processor", async () => {
    // The fake GPU of this test (encoderProbe) is an NVIDIA one.
    const det = page.locator("dialog.settings .set-detect");
    await expect.poll(() => det.textContent()).toBe(t("settings.gpuFound", { label: "NVIDIA (NVENC)", unused: "" }));
    const view = (await (await fetch(srv.url + "/api/settings/acceleration")).json()) as AccelerationView;
    expect(view).toMatchObject({ preference: "gpu", encoder: "h264_nvenc", label: "NVIDIA (NVENC)" });
    expect(await page.locator('dialog.settings .set-choice[data-accel="gpu"]').getAttribute("class")).toContain("on");
    expect(await page.locator("dialog.settings").textContent()).toContain("The editor's preview always uses the graphics card (WebGL)");
    await page.click('dialog.settings .set-choice[data-accel="cpu"]');
    await expect.poll(async () => JSON.parse(await readFile(settings.file, "utf8")).acceleration).toBe("cpu");
    expect(getAcceleration()).toBe("cpu");
    expect(await chooseEncoder()).toBe("libx264");
    await expect.poll(() => det.textContent()).toContain("not used: you chose the processor");
    expect(await page.locator('dialog.settings .set-choice[data-accel="cpu"]').getAttribute("class")).toContain("on");
    // A bad value is refused.
    const bad = await fetch(srv.url + "/api/settings", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ acceleration: "quantum" }) });
    expect(bad.status).toBe(400);
  });

  it("survives a restart", async () => {
    const again = await new UserSettings(settings.file).load();
    expect(again.value).toMatchObject({ model: "claude-sonnet-5-5", effort: "high", proxySize: 480, agentAuth: "apiKey", acceleration: "cpu" });
    expect(again.apiKey).toBe(GOOD);
  });

  it("removing the key", async () => {
    const claude = page.locator('dialog.settings .ag-card[data-agent="claude"]');
    await page.click('dialog.settings .set-nav-item[data-sec="assistentes"]');
    await claude.locator('[data-act="key"]').click();
    await claude.locator(`button:has-text('${t("agents.removeKey")}')`).click();
    await expect.poll(() => claude.textContent()).toContain(t("agents.needAuth"));
    expect(existsSync(path.join(dir, "user", "anthropic-key"))).toBe(false);
  });

  it("back to the Claude account: the key is not passed to Claude Code; a signed-in account is shown", async () => {
    await page.selectOption("dialog.settings select.set-auth", "subscription");
    await expect.poll(async () => ((await (await fetch(srv.url + "/api/settings")).json()) as SettingsView).agentAuth).toBe("subscription");
    loginState = { loggedIn: true, email: "pessoa@exemplo.com" };
    await page.click("dialog.settings header button");
    await page.click("#settings");
    await expect.poll(() => page.locator('dialog.settings .ag-card[data-agent="claude"]').textContent()).toContain(t("agents.connected", { via: t("agentsSrv.viaClaudeEmail", { email: "pessoa@exemplo.com" }) }));
    await fetch(srv.url + "/api/chat", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "oi de novo" }) });
    await expect.poll(() => agent.calls.length).toBe(2);
    expect(agent.calls[1].options.env?.ANTHROPIC_API_KEY).toBeUndefined();
    await page.click("dialog.settings header button");
  });

  it("no errors in the page", () => {
    expect(errors).toEqual([]);
  });
});
