/**
 * Code editor of the animations ("Código" in the sequence editor,
 * web/src/ui/code-editor.ts): the file routes of src/server/sequence.ts
 * (confined to the animation's folder, hash check) and the panel driven in
 * headless Chrome like a person would: open it, see the highlighting, edit,
 * save, and the file, the sequence model and the live preview follow.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { copyFile, mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { makeSample } from "../examples/make-sample.js";
import { ffmpegPath, run } from "../src/core/ffmpeg.js";
import { parseProject, type Project } from "../src/schema/project.js";
import { sequenceHash } from "../src/server/sequence.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import { TARJA } from "./fixtures/hf-sequences.js";
import { freshDir } from "./helpers.js";
import { t } from "../src/i18n/index.js";

const require = createRequire(import.meta.url);
/** The lower third with an external stylesheet (a file the code editor edits besides the HTML). */
const TARJA_CSS = TARJA.replace('<script src="gsap.min.js"></script>', '<script src="gsap.min.js"></script>\n  <link rel="stylesheet" href="tema.css" />');
const TEMA = `/* Cores da tarja */\n#barra { background: rgb(13, 36, 40) !important; }\n`;

describe("code editor: file routes", () => {
  let srv: RunningServer;
  let dir: string;
  let anim: string;
  const api = (p: string, body?: unknown, method = "PUT") =>
    fetch(srv.url + p, body === undefined ? undefined : { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const get = (rel: string) => api(`/api/sequence/tarja/file?path=${encodeURIComponent(rel)}`);

  beforeAll(async () => {
    dir = await freshDir("code-editor-routes");
    anim = path.join(dir, "animacoes", "tarja");
    await mkdir(path.join(anim, "compositions"), { recursive: true });
    await writeFile(path.join(anim, "index.html"), TARJA_CSS);
    await writeFile(path.join(anim, "tema.css"), TEMA);
    await writeFile(path.join(anim, "compositions", "intro.html"), "<div>intro</div>\n");
    await writeFile(path.join(anim, ".oculto.css"), "body{}");
    await writeFile(path.join(anim, "som.mp3"), "not text");
    await writeFile(path.join(anim, "grande.json"), "x".repeat(1024 * 1024 + 10));
    await writeFile(path.join(dir, "segredo.css"), "senha");
    await symlink(path.join(dir, "segredo.css"), path.join(anim, "fora.css")).catch(() => {});
    await writeFile(path.join(dir, "Teste.chris"), JSON.stringify(parseProject({ assets: [{ id: "tarja", type: "hyperframes", path: "animacoes/tarja/index.html" }] })));
    srv = await startServer({ projectFile: path.join(dir, "Teste.chris"), port: 0, log: false, renderHyperframes: false });
  });
  afterAll(async () => srv?.close());

  it("lists the text files of the folder (entry first; no dot files, links, binaries or big files)", async () => {
    const r = await api("/api/sequence/tarja/files");
    expect(r.status).toBe(200);
    const j = await r.json();
    expect(j.entry).toBe("index.html");
    expect(j.files.map((f: { path: string }) => f.path)).toEqual(["index.html", "compositions/intro.html", "tema.css"]);
  });

  it("reads and writes a file with the hash; a stale hash is refused with the current text", async () => {
    const r0 = await get("tema.css");
    expect(r0.status).toBe(200);
    const j0 = await r0.json();
    expect(j0).toMatchObject({ path: "tema.css", text: TEMA, hash: sequenceHash(TEMA) });
    const next = TEMA.replace("rgb(13, 36, 40)", "rgb(255, 0, 0)");
    const w = await api("/api/sequence/tarja/file", { path: "tema.css", hash: j0.hash, text: next });
    expect(w.status).toBe(200);
    expect((await w.json()).hash).toBe(sequenceHash(next));
    expect(await readFile(path.join(anim, "tema.css"), "utf8")).toBe(next);
    const stale = await api("/api/sequence/tarja/file", { path: "tema.css", hash: j0.hash, text: "x" });
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ hash: sequenceHash(next), text: next });
    expect(await readFile(path.join(anim, "tema.css"), "utf8")).toBe(next);
    // Nested paths with either separator.
    expect((await get("compositions\\intro.html")).status).toBe(200);
  });

  it("never leaves the animation's folder and only takes text files", async () => {
    for (const bad of ["../../Teste.chris", "../segredo.css", "compositions/../../segredo.css", "/etc/passwd", "C:\\Windows\\win.ini", ".oculto.css", "./tema.css", ""]) {
      const r = await get(bad);
      expect(r.status, bad).toBe(400);
    }
    // A link inside the folder that points out of it.
    expect((await get("fora.css")).status).toBe(400);
    expect((await api("/api/sequence/tarja/file", { path: "fora.css", hash: sequenceHash("senha"), text: "roubado" })).status).toBe(400);
    expect(await readFile(path.join(dir, "segredo.css"), "utf8")).toBe("senha");
    expect((await api("/api/sequence/tarja/file", { path: "../../Teste.chris", hash: "", text: "{}" })).status).toBe(400);
    expect((await get("som.mp3")).status).toBe(400);
    expect((await get("grande.json")).status).toBe(413);
    expect((await get("nada.css")).status).toBe(404);
    expect((await api("/api/sequence/nada/file?path=tema.css")).status).toBe(404);
  });
});

describe("code editor: panel in the sequence editor", () => {
  let srv: RunningServer;
  let browser: Browser;
  let page: Page;
  let html: string;
  let css: string;
  const errors: string[] = [];
  const poll = <T>(fn: () => T | Promise<T>) => expect.poll(fn, { timeout: 10_000 });
  const code = () => page.evaluate(() => window.chrisCut.sequence.code.state);
  const liveDoc = <T>(fn: (d: Document) => T) =>
    page.evaluate(`(${fn.toString()})(document.querySelector(".live-comp").contentDocument)`) as Promise<T>;
  /** Selects the only match of `text` with the editor's search (Ctrl+F) and types `by` over it. */
  async function replaceInEditor(text: string, by: string) {
    await page.locator(".code-pane .cm-content").click();
    await page.keyboard.press("Control+Home");
    await page.keyboard.press("Control+f");
    const field = page.locator(".cm-search input[name=search]");
    await field.fill("");
    await field.pressSequentially(text);
    await field.press("Enter");
    await page.keyboard.press("Escape");
    await page.keyboard.type(by);
  }

  /** Screenshot for the docs (only with CODE_SHOTS=<folder>): the lower third on screen, finished proxy toasts closed. */
  async function shot(name: string) {
    const dir = process.env.CODE_SHOTS;
    if (!dir) return;
    for (const x of await page.locator(".job.done .x").all()) await x.click().catch(() => {});
    await page.evaluate(() => window.chrisCut.sequence.seek(2));
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(dir, `${name}.png`) });
  }

  beforeAll(async () => {
    const dir = await freshDir("code-editor-ui");
    const file = await makeSample(dir, { long: false });
    const anim = path.join(dir, "animacoes", "tarja");
    await mkdir(anim, { recursive: true });
    await copyFile(require.resolve("gsap/dist/gsap.min.js"), path.join(anim, "gsap.min.js"));
    html = path.join(anim, "index.html");
    css = path.join(anim, "tema.css");
    await writeFile(html, TARJA_CSS);
    await writeFile(css, TEMA);
    await run(ffmpegPath(), ["-v", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=880:duration=1.2", path.join(anim, "whoosh.mp3")]);
    const p: Project = JSON.parse(await readFile(file, "utf8"));
    p.assets.push({ id: "tarja", type: "hyperframes", path: "animacoes/tarja/index.html", name: "tarja" });
    p.tracks.push({ id: "v4", name: "Tarja", hidden: false, muted: false, locked: false });
    p.clips.push({ id: "hf1", asset: "tarja", track: "v4", start: 0, in: 0, out: 3 } as Project["clips"][number]);
    await writeFile(file, JSON.stringify(p, null, 2));
    srv = await startServer({ projectFile: file, port: 0, log: false, renderHyperframes: false });
    browser = await chromium.launch({ args: ["--enable-blink-features=CanvasDrawElement", "--autoplay-policy=no-user-gesture-required"] });
    page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: process.env.CODE_SHOTS ? 2 : 1 });
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("dialog", (d) => void d.accept());
    // The code beside the preview (these tests use it with the timeline); the floating window has its own test.
    await page.addInitScript(() => (localStorage.setItem("chrisCut.chatOpen", "0"), localStorage.getItem("chrisCut.codeFloating") ?? localStorage.setItem("chrisCut.codeFloating", "0")));
    await page.goto(srv.url);
    await page.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 90_000 });
    await page.evaluate(() => window.chrisCut.sequence.open("hf1"));
    await page.waitForFunction(() => !!(document.querySelector<HTMLIFrameElement>(".live-comp")?.contentWindow as unknown as { __player?: unknown })?.__player);
  });

  afterAll(async () => {
    await browser?.close();
    await srv?.close();
  });

  it("E opens the panel next to the preview: files as tabs, the HTML highlighted, the preview narrower", async () => {
    const frameBefore = (await page.locator(".seq-frame").boundingBox())!;
    await page.locator(".seq-bar").click({ position: { x: 400, y: 10 } });
    await page.keyboard.press("e");
    await page.waitForSelector(".code-pane .cm-editor .cm-content");
    await poll(async () => (await code()).file).toBe("index.html");
    expect(await page.locator(".seq-code-btn.on").count()).toBe(1);
    const tabs = await page.locator(".code-tab").evaluateAll((ts) => ts.map((tt) => (tt as HTMLElement).dataset.path));
    expect(tabs[0]).toBe("index.html");
    expect(tabs).toContain("tema.css");
    // Highlighting (the parser works in slices: wait for it): tags and attributes of the HTML,
    // properties, numbers and keywords of its <style>, then the <script> once scrolled to.
    for (const tok of ["tok-tagName", "tok-attributeName", "tok-attributeValue", "tok-propertyName", "tok-number", "tok-keyword"])
      await expect.poll(() => page.locator(`.code-pane .cm-content .${tok}`).count(), { message: tok, timeout: 10_000 }).toBeGreaterThan(0);
    await page.locator(".code-pane .cm-scroller").evaluate((s) => (s.scrollTop = s.scrollHeight));
    for (const tok of ["tok-comment", "tok-definitionKeyword", "tok-string", "tok-function"])
      await expect.poll(() => page.locator(`.code-pane .cm-content .${tok}`).count(), { message: tok, timeout: 10_000 }).toBeGreaterThan(0);
    await page.locator(".code-pane .cm-scroller").evaluate((s) => (s.scrollTop = 0));
    expect(await page.locator(".code-pane .cm-lineNumbers .cm-gutterElement").count()).toBeGreaterThan(10);
    // Side by side: the panel on the right of the preview, which got smaller and does not overlap it.
    const pane = (await page.locator(".code-pane").boundingBox())!;
    const frame = (await page.locator(".seq-frame").boundingBox())!;
    expect(frame.x + frame.width).toBeLessThanOrEqual(pane.x + 1);
    expect(frame.width).toBeLessThanOrEqual(frameBefore.width + 1);
    await shot("code-panel");
  });

  it("the large floating window: almost the whole screen, with Save and Close; remembered; docks back", async () => {
    await page.locator(".code-dock").click();
    await page.waitForSelector(".code-pane.floating");
    const vp = page.viewportSize()!;
    const pane = (await page.locator(".code-pane").boundingBox())!;
    expect(pane.width).toBeGreaterThan(vp.width * 0.9);
    expect(pane.height).toBeGreaterThan(vp.height * 0.9);
    expect(await page.locator(".code-backdrop").isVisible()).toBe(true);
    expect(await page.locator(".code-pane .code-save").isVisible()).toBe(true);
    expect(await page.evaluate(() => localStorage.getItem("chrisCut.codeFloating"))).toBe("1");
    await shot("code-floating");
    // Close: gone with its backdrop; E opens it floating again.
    await page.locator(".code-close").click();
    await page.waitForSelector(".code-pane", { state: "hidden" });
    expect(await page.locator(".code-backdrop").isVisible()).toBe(false);
    await page.locator(".seq-bar").click({ position: { x: 400, y: 10 } });
    await page.keyboard.press("e");
    await page.waitForSelector(".code-pane.floating .cm-editor");
    // Back beside the preview (the next tests use it there).
    await page.locator(".code-dock").click();
    await page.waitForSelector(".code-pane:not(.floating)");
    expect(await page.locator(".code-backdrop").isVisible()).toBe(false);
    const frame = (await page.locator(".seq-frame").boundingBox())!;
    expect(frame.x + frame.width).toBeLessThanOrEqual((await page.locator(".code-pane").boundingBox())!.x + 1);
  });

  it("typing does not reach the app's shortcuts; Ctrl+S saves the HTML: file, model, live preview and undo follow", async () => {
    const hash0 = (await page.evaluate(() => window.chrisCut.sequence.state)).hash;
    const time0 = (await page.evaluate(() => window.chrisCut.sequence.state)).time;
    await replaceInEditor(">Ana Souza<", ">Bia Lima K J L <");
    // Space, K, J, L and E were typed into the code, not played/shuttled or toggled.
    expect(await page.evaluate(() => document.querySelector<HTMLElement>("#play")!.dataset.icon)).toBe("play");
    expect((await page.evaluate(() => window.chrisCut.sequence.state)).time).toBe(time0);
    expect((await code()).visible).toBe(true);
    expect((await code()).dirty).toBe(true);
    expect(await page.locator('.code-tab.on .code-dot').count()).toBe(1);
    expect(await readFile(html, "utf8")).toBe(TARJA_CSS);
    await shot("code-modified");
    await page.keyboard.press("Control+s");
    await poll(() => readFile(html, "utf8")).toContain(">Bia Lima K J L </h1>");
    expect(await readFile(html, "utf8")).toBe(TARJA_CSS.replace(">Ana Souza<", ">Bia Lima K J L <"));
    await poll(async () => (await code()).dirty).toBe(false);
    expect(await page.locator(".code-dot").count()).toBe(0);
    // The sequence took the new version (hash) and the live page shows the text.
    await poll(async () => (await page.evaluate(() => window.chrisCut.sequence.state)).hash).not.toBe(hash0);
    await poll(() => liveDoc((d) => d.querySelector("#nome")?.textContent)).toBe("Bia Lima K J L ");
    // One step of the project's undo history: Ctrl+Z (outside the editor) restores the file, and the buffer follows.
    await page.locator(".seq-bar").click({ position: { x: 400, y: 10 } });
    await page.keyboard.press("Control+z");
    await poll(() => readFile(html, "utf8")).toBe(TARJA_CSS);
    await poll(async () => (await code()).text).toBe(TARJA_CSS);
    await poll(() => liveDoc((d) => d.querySelector("#nome")?.textContent)).toBe("Ana Souza");
  });

  it("an external change refreshes a clean buffer; with local edits it shows a notice, and a stale save offers reload / overwrite", async () => {
    // Clean buffer: follows the file (the sequence watches it).
    await writeFile(html, TARJA_CSS.replace(">Reitora<", ">Diretora<"));
    await poll(async () => (await code()).text).toContain(">Diretora<");
    expect((await code()).dirty).toBe(false);
    // Local edits, then someone else writes: notice, nothing clobbered.
    await replaceInEditor(">Diretora<", ">Vice<");
    await writeFile(html, TARJA_CSS.replace(">Reitora<", ">Pró-reitora<"));
    await page.waitForSelector(".code-notice:not([hidden])", { timeout: 10_000 });
    expect(await page.locator(".code-notice").textContent()).toMatch(/changed outside the editor/);
    expect((await code()).text).toContain(">Vice<");
    expect((await code()).dirty).toBe(true);
    // Saving on the old version: refused (409), the conflict notice offers to overwrite.
    await page.locator(".code-pane .cm-content").click();
    await page.keyboard.press("Control+s");
    await poll(() => page.locator(".code-notice").textContent()).toMatch(/Nothing was saved/);
    expect(await readFile(html, "utf8")).toContain(">Pró-reitora<");
    await shot("code-conflict");
    await page.locator(".code-notice button", { hasText: "Overwrite" }).click();
    await poll(() => readFile(html, "utf8")).toContain(">Vice<");
    await poll(async () => (await code()).dirty).toBe(false);
    expect(await page.locator(".code-notice").isHidden()).toBe(true);
    await poll(() => liveDoc((d) => d.querySelector("#cargo")?.textContent)).toBe("Vice");
  });

  it("another file of the folder (CSS) is saved through the file route and the live preview reloads with it", async () => {
    await page.locator('.code-tab[data-path="tema.css"]').click();
    await poll(async () => (await code()).file).toBe("tema.css");
    await page.waitForSelector(".code-pane .cm-content .tok-propertyName");
    expect(await liveDoc((d) => getComputedStyle(d.querySelector("#barra")!).backgroundColor)).toBe("rgb(13, 36, 40)");
    await replaceInEditor("rgb(13, 36, 40)", "rgb(255, 0, 0)");
    await page.locator(".code-save").click();
    await poll(() => readFile(css, "utf8")).toBe(TEMA.replace("rgb(13, 36, 40)", "rgb(255, 0, 0)"));
    await poll(() => liveDoc((d) => { const b = d.querySelector("#barra"); return b ? getComputedStyle(b).backgroundColor : ""; })).toBe("rgb(255, 0, 0)");
    await shot("code-css");
    // Undo from the project's history writes the CSS back.
    await page.locator(".seq-bar").click({ position: { x: 400, y: 10 } });
    await page.keyboard.press("Control+z");
    await poll(() => readFile(css, "utf8")).toBe(TEMA);
    await poll(async () => (await code()).text).toBe(TEMA);
    // The close button hides the panel; the preview takes the room back.
    await page.locator(".code-pane .code-close").click();
    expect(await page.locator(".code-pane").isHidden()).toBe(true);
    expect(errors).toEqual([]);
  });
});
