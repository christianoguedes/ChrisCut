/**
 * User settings (⚙): the AI assistants' cards (Claude: account or API key; the
 * key is tried, saved apart and never sent back), default model and effort (used by the chat),
 * recursos folder, preview quality and the graphics card or processor for
 * encoding (with a fake GPU). The key check and Claude Code are
 * faked: no call to the real API or CLI.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { makeSample } from "../examples/make-sample.js";
import { getProxyShortSide } from "../src/core/proxy.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import { captionStyleName, captionStylesOf, newProjectCaptionStyle, UserSettings, type Settings } from "../src/server/settings.js";
import type { AccelerationView, SettingsView } from "../src/server/types.js";
import { chooseEncoder, getAcceleration, setAcceleration, setEncoderProbe } from "../src/core/gpu.js";
import { fakeAgent } from "./fake-agent.js";
import { freshDir } from "./helpers.js";
import { getLocale, setLocale, t } from "../src/i18n/index.js";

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
  await page.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 90_000 });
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
    // The file is written before the renders are told: wait for what they will use.
    await expect.poll(() => getAcceleration()).toBe("cpu");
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

describe("caption styles (docs/TEXT-JOURNEY.md 6.3, 9.1 D2)", () => {
  const put = (body: unknown) => fetch(srv.url + "/api/settings", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  type Stored = NonNullable<Settings["captionStyle"]>;
  const look = (style: Record<string, string | number | boolean | null>, place?: Stored["place"]): Stored => ({ ref: 1080, style: { fontFamily: "Georgia", fontSize: 80, animation: "cor", ...style }, ...(place ? { place } : {}) });

  it("older settings: the old 'my default' becomes 'My style' and the default, then the built-in styles (nothing written)", async () => {
    const own = await new UserSettings(path.join(dir, "styles-old", "settings.json")).load();
    await own.update({ captionStyle: look({ color: "#00FF00" }), captionFont: "Georgia" });
    const { styles, defaultId } = captionStylesOf(own.value);
    expect(styles.map((s) => s.id)).toEqual(["mine", "reels", "minimal", "box"]);
    expect(styles.map((s) => s.name)).toEqual([t("captionStyle.builtin_mine"), t("captionStyle.builtin_reels"), t("captionStyle.builtin_minimal"), t("captionStyle.builtin_box")]);
    expect(defaultId).toBe("mine");
    expect(styles[0].style.style).toMatchObject({ color: "#00FF00" });
    expect(JSON.parse(await readFile(own.file, "utf8"))).not.toHaveProperty("captionStyles");
    // No old look: "My style" is the app's default look with the settings' font.
    const fresh = await new UserSettings(path.join(dir, "styles-fresh", "settings.json")).load();
    await fresh.update({ captionFont: "Arial" });
    expect(captionStylesOf(fresh.value).styles[0].style.style).toMatchObject({ fontFamily: "Arial", animation: "palavra" });
  });

  it("the default style is the old 'my default' both ways; a new project starts from the last look, else the default", async () => {
    const own = await new UserSettings(path.join(dir, "styles-sync", "settings.json")).load();
    expect(newProjectCaptionStyle(own.value)).toBeUndefined();
    const { styles } = captionStylesOf(own.value);
    await own.update({ captionStyles: [...styles.map((x) => ({ id: x.id, name: x.name, style: x.style as Stored })), { id: "mine2", name: "Mine 2", style: look({ color: "#123456", fontFamily: "Verdana" }) }], captionStyleDefault: "mine2" });
    expect(own.value.captionStyleDefault).toBe("mine2");
    expect(own.value.captionStyle?.style).toMatchObject({ color: "#123456" });
    expect(own.value.captionFont).toBe("Verdana");
    expect(newProjectCaptionStyle(own.value)?.style).toMatchObject({ color: "#123456" });
    // "Save as my default" (the inspector, or an older app): the default style's look changes.
    await own.update({ captionStyle: look({ color: "#ABCDEF" }) });
    expect(own.value.captionStyles?.find((s) => s.id === "mine2")?.style.style).toMatchObject({ color: "#ABCDEF" });
    expect(own.value.captionStyles?.find((s) => s.id === "mine")?.style.style).not.toMatchObject({ color: "#ABCDEF" });
    // An unknown default: the first one.
    await own.update({ captionStyleDefault: "gone" });
    expect(own.value.captionStyleDefault).toBe("mine");
    // The last look wins (D2), with its position.
    await own.update({ captionStyleLast: look({ color: "#FEDCBA" }, { w: 1080, h: 1920, y: 1500 }) });
    expect(newProjectCaptionStyle(own.value)).toMatchObject({ style: { color: "#FEDCBA" }, place: { y: 1500 } });
    const again = await new UserSettings(own.file).load();
    expect(again.value.captionStyleLast?.place).toEqual({ w: 1080, h: 1920, y: 1500 });
    expect(again.value.captionStyles).toHaveLength(5);
  });

  it("saving caption styles keeps the other settings (the chat's model, effort and the account's models)", async () => {
    const own = await new UserSettings(path.join(dir, "styles-keep", "settings.json")).load();
    await own.update({ model: "claude-opus-5-5", effort: "high", claudeModels: ["claude-sonnet-5-5", "claude-opus-5-5"], captionFont: "Georgia" });
    const { styles } = captionStylesOf(own.value);
    await own.update({ captionStyles: [...styles.map((x) => ({ id: x.id, name: x.name, style: x.style as Stored })), { id: "k1", name: "K1", style: look({ color: "#112233" }) }], captionStyleDefault: "k1" });
    await own.update({ captionStyleLast: look({ color: "#445566" }) });
    await own.update({ captionStyle: look({ color: "#778899" }) });
    const onDisk = JSON.parse(await readFile(own.file, "utf8")) as Settings;
    for (const v of [own.value, onDisk, (await new UserSettings(own.file).load()).value])
      expect(v).toMatchObject({ model: "claude-opus-5-5", effort: "high", claudeModels: ["claude-sonnet-5-5", "claude-opus-5-5"], captionStyleDefault: "k1" });
  });

  it("the API: the styles always come in the view; only looks a project could hold are kept", async () => {
    const v0 = (await (await fetch(srv.url + "/api/settings")).json()) as SettingsView;
    expect(v0.captionStyles?.map((s) => s.id)).toEqual(["mine", "reels", "minimal", "box"]);
    expect(v0.captionStyleDefault).toBe("mine");
    const list = [...v0.captionStyles!, { id: "s1", name: "Reels pink", style: look({ color: "#FF00FF", shadowColor: "#00FF00" }, { w: 1080, h: 1920, x: 500, y: 1400, maxWidth: 900, align: "center" }) }];
    let r = await put({ captionStyles: list, captionStyleDefault: "s1", captionStyleLast: list[4].style });
    expect(r.status).toBe(200);
    const v1 = (await r.json()) as SettingsView;
    expect(v1.captionStyles).toHaveLength(5);
    expect(v1.captionStyleDefault).toBe("s1");
    expect(v1.captionStyle?.style).toMatchObject({ color: "#FF00FF", shadowColor: "#00FF00" });
    expect(v1.captionStyleLast?.place).toMatchObject({ x: 500, y: 1400 });
    const bad = [
      { captionStyles: [] },
      { captionStyles: [{ id: "a", name: "A", style: look({ animation: "nope" }) }] },
      { captionStyles: [{ id: "a", name: "A", style: look({}) }, { id: "a", name: "B", style: look({}) }] },
      { captionStyles: [{ id: "a", name: " ", style: look({}) }] },
      { captionStyles: Array.from({ length: 25 }, (_, i) => ({ id: `s${i}`, name: `S${i}`, style: look({}) })) },
      { captionStyleLast: look({}, { w: 0, h: 1920 }) },
      { captionStyleLast: look({ shadowColor: "red" }) },
      { captionStyleLast: { ...look({ animation: "custom" }), custom: { name: "x", code: "function draw(w){ return window; }" } } },
    ];
    for (const b of bad) expect((await put(b)).status).toBe(400);
    // Nothing changed by the refused ones.
    const v2 = (await (await fetch(srv.url + "/api/settings")).json()) as SettingsView;
    expect(v2.captionStyles).toEqual(v1.captionStyles);
  });

  it("W6: the built-in styles' names follow the interface language until the person renames them", async () => {
    const own = await new UserSettings(path.join(dir, "styles-lang", "settings.json")).load();
    const names = () => captionStylesOf(own.value).styles.map((s) => s.name);
    const before = getLocale();
    try {
      // The list is first written while the app is in Portuguese, with "Reels yellow" renamed.
      setLocale("pt-BR");
      const { styles } = captionStylesOf(own.value);
      expect(styles.map((s) => s.name)).toEqual(["Meu estilo", "Reels amarelo", "Minimal", "Caixa preta"]);
      await own.update({ captionStyles: styles.map((x) => ({ id: x.id, name: x.id === "reels" ? "Amarelão" : x.name, style: x.style as Stored })) });
      expect((JSON.parse(await readFile(own.file, "utf8")) as Settings).captionStyles?.map((s) => s.name)).toEqual(["Meu estilo", "Amarelão", "Minimal", "Caixa preta"]);
      // In English the names not renamed are English; the renamed one stays.
      setLocale("en-US");
      expect(names()).toEqual(["My style", "Amarelão", "Minimal", "Black box"]);
      setLocale("es");
      expect(names()).toEqual(["Mi estilo", "Amarelão", "Minimalista", "Caja negra"]);
      // Renamed later, in Spanish: it keeps that name in every language.
      await own.update({ captionStyles: captionStylesOf(own.value).styles.map((x) => ({ id: x.id, name: x.id === "box" ? "Caja de Ana" : x.name, style: x.style as Stored })) });
      setLocale("zh-CN");
      expect(names()).toEqual(["我的样式", "Amarelão", "极简", "Caja de Ana"]);
      // A style of the person's own that happens to be called like a built-in one keeps its name.
      expect(captionStyleName("s123", "Black box")).toBe("Black box");
    } finally {
      setLocale(before);
    }
    // The API view gives the names in the app's language too (the tests run in English).
    const r = await put({ captionStyles: [{ id: "mine", name: "Meu estilo", style: look({}) }, { id: "box", name: "Caixa preta", style: look({}) }, { id: "x1", name: "Meu estilo", style: look({}) }] });
    expect(r.status).toBe(200);
    expect(((await r.json()) as SettingsView).captionStyles?.map((s) => s.name)).toEqual(["My style", "Black box", "Meu estilo"]);
  });
});

describe("test isolation (test/setup-env.ts)", () => {
  it("each test file starts with empty user settings: what an earlier file or run saved (e.g. the account's models) does not leak", async () => {
    const file = process.env.CHRISCUT_SETTINGS!;
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify({ claudeModels: ["claude-sonnet-5-5"], effort: "low" }), "utf8");
    vi.resetModules();
    await import("./setup-env.js");
    expect(existsSync(file)).toBe(false);
    expect((await new UserSettings(file).load()).value.claudeModels).toBeUndefined();
  });
});
