/**
 * The desktop app (Electron), run from the sources: start screen, opening a
 * project, the settings, the menu, the recent projects and a project from a
 * newer ChrisCut. Needs a display
 * (on Linux CI: xvfb-run); skipped without one.
 */
import { afterEach, describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { _electron as electron, type ElectronApplication } from "playwright";
import { makeSample } from "../examples/make-sample.js";
import { saveProject } from "../src/core/project-io.js";
import { t } from "../src/i18n/index.js";
import { APP_RELEASES_URL } from "../src/schema/doc-version.js";
import { near } from "./helpers.js";

const require = createRequire(import.meta.url);

const ROOT = path.resolve(import.meta.dirname, "..");
const MAIN = path.join(ROOT, "dist", "electron", "main.js");
const canRun = process.platform === "win32" || process.platform === "darwin" || !!process.env.DISPLAY;

let app: ElectronApplication | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

describe.skipIf(!canRun)("desktop app", () => {
  it("start screen → project → settings → menu → recent projects", async () => {
    if (!existsSync(MAIN)) throw new Error("rode `npm run build` antes");
    const dir = path.join(ROOT, "test", ".tmp", "desktop");
    await rm(dir, { recursive: true, force: true });
    await mkdir(dir, { recursive: true });
    const file = await makeSample(path.join(dir, "proj"), { long: false });
    const env = { ...process.env, CHRISCUT_SETTINGS: path.join(dir, "settings", "settings.json"), CHRISCUT_RECURSOS: path.join(dir, "rec"), CHRISCUT_AGENTS_SYSTEM: "0" };
    // Its own profile, kept between the launches of this test only: the machine's one remembers the last run's choices ("Start with").
    const launch = (...args: string[]) => electron.launch({ args: [ROOT, "--no-sandbox", `--user-data-dir=${path.join(dir, "profile")}`, ...args], env });

    // First run: the setup (onboarding); finishing it leads to the start screen, with no recent projects.
    app = await launch();
    let w = await app.firstWindow();
    await w.waitForSelector("body.ob .ob-hero");
    expect(await w.textContent(".ob-body h1")).toContain(t("onboarding.h1b"));
    // Every step before the summary (one of them: Remotion animations).
    // Next until the summary, each click waiting for its step to show (a click on a busy machine may come
    // before the window is ready for it: it is made again rather than counted).
    const stepNow = () => w.evaluate(() => document.getElementById("body")?.dataset.step ?? "");
    for (let i = 0; i < 20 && (await stepNow()) !== "pronto"; i++) {
      const was = await stepNow();
      await w.click("#next");
      await w.waitForFunction((s) => (document.getElementById("body")?.dataset.step ?? "") !== s, was, { timeout: 5000 }).catch(() => {});
    }
    await w.waitForSelector(".ob-summary");
    await w.click("#next");
    await w.waitForSelector("#new");
    expect(JSON.parse(await readFile(path.join(dir, "settings", "settings.json"), "utf8")).onboarded).toBe(true);
    expect(await w.textContent("#recent")).toContain(t("start.empty"));
    await app.close();

    // A .chris file given on the command line (double click, "Abrir com").
    expect(path.basename(file)).toBe("Exemplo.chris");
    app = await launch(file);
    w = await app.firstWindow();
    await w.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 30000 });
    expect(await w.evaluate(() => typeof window.chrisDesktop?.pickFolder)).toBe("function");
    // A file dropped on the page: the bridge says where it is on this computer ("" when it has no file on disk).
    expect(await w.evaluate(() => (window.chrisDesktop as unknown as { pathForFile(f: File): string }).pathForFile(new File(["x"], "pasted.txt")))).toBe("");
    await w.evaluate(() => document.body.append(Object.assign(document.createElement("input"), { type: "file", id: "bridge-probe", hidden: true })));
    await w.setInputFiles("#bridge-probe", file);
    expect(await w.evaluate(() => (window.chrisDesktop as unknown as { pathForFile(f: File): string }).pathForFile((document.getElementById("bridge-probe") as HTMLInputElement).files![0]))).toBe(file);
    await w.evaluate(() => document.getElementById("bridge-probe")!.remove());
    // HTML-in-Canvas is on (CanvasDrawElement flag in Electron 45): animations play live in the preview.
    expect(await w.evaluate(() => window.chrisCut.engine.liveSupported)).toBe(true);
    // Arquivo › Configurações… opens the settings dialog.
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send("menu", "settings"));
    await w.waitForSelector("dialog.settings");
    expect(await w.textContent(".set-foot")).toContain(path.join(dir, "settings", "settings.json"));
    const menu = await app.evaluate(({ Menu }) => Menu.getApplicationMenu()!.items.map((i) => i.label));
    expect(menu).toEqual(expect.arrayContaining([t("render.file"), t("desktop.mView"), t("desktop.mHelp")]));
    await app.close();
    expect(JSON.parse(await readFile(path.join(dir, "settings", "desktop.json"), "utf8")).recent).toEqual([file]);

    // Next run: it is in the recent list and opens from there.
    app = await launch();
    w = await app.firstWindow();
    await w.waitForSelector("#recent li button");
    expect(await w.getAttribute("#recent li button", "title")).toBe(file);
    expect(await w.textContent("#recent li .name")).toBe("Exemplo");
    expect(await w.textContent("#recent li .dir")).toBe(path.dirname(file).split(path.sep).filter(Boolean).slice(-2).join(` ${path.sep} `));
    await w.click("#recent li button");
    await w.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 30000 });

    // A project saved by a newer ChrisCut: a dialog offers the update (the releases page) and nothing opens.
    const newer = path.join(dir, "futuro", "Futuro.chris");
    await mkdir(path.dirname(newer), { recursive: true });
    await writeFile(newer, JSON.stringify({ ...JSON.parse(await readFile(file, "utf8")), version: "999.0.0" }));
    await app.evaluate(({ dialog, shell }) => {
      const g = globalThis as unknown as { __calls: unknown[] };
      g.__calls = [];
      // The native dialog cannot be clicked from a test: record it and answer "Download the update".
      dialog.showMessageBox = (async (...a: unknown[]) => {
        g.__calls.push({ box: a.at(-1) });
        return { response: 0, checkboxChecked: false };
      }) as typeof dialog.showMessageBox;
      shell.openExternal = (async (url: string) => {
        g.__calls.push({ url });
      }) as typeof shell.openExternal;
    });
    const before = w.url();
    await w.evaluate((f) => (window.chrisDesktop as unknown as { openRecent(file: string): Promise<void> }).openRecent(f), newer);
    const calls = (await app.evaluate(() => (globalThis as unknown as { __calls: unknown[] }).__calls)) as [{ box: { buttons: string[]; detail: string; title: string } }, { url: string }];
    expect(calls[0].box.title).toBe(t("docVersion.title"));
    expect(calls[0].box.buttons).toEqual([t("docVersion.download"), t("docVersion.cancel")]);
    expect(calls[0].box.detail).toContain("999.0.0");
    expect(calls[1]).toEqual({ url: APP_RELEASES_URL });
    expect(w.url()).toBe(before);
    expect(JSON.parse(await readFile(path.join(dir, "settings", "desktop.json"), "utf8")).recent).not.toContain(newer);
    await app.close();

    // New project: a name and a folder; a folder named after it is made there and the project opens.
    const parent = path.join(dir, "Projetos");
    await mkdir(parent, { recursive: true });
    app = await launch();
    w = await app.firstWindow();
    await w.waitForSelector("#recent li button");
    await app.evaluate(({ dialog }, p) => {
      dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [p] })) as unknown as typeof dialog.showOpenDialog;
    }, parent);
    await w.click("#new");
    await w.waitForSelector("dialog#np[open]");
    expect(await w.inputValue("#np-name")).toBe(t("start.npNameDefault"));
    await w.click("#np-choose");
    await w.waitForFunction((p) => document.querySelector("#np-parent")?.textContent === p, parent);
    await w.fill("#np-name", "");
    expect(await w.isDisabled("#np-create")).toBe(true);
    await w.fill("#np-name", "Minha Série");
    expect(await w.getAttribute("#np-where", "title")).toBe(path.join(parent, "Minha Série"));
    expect(await w.textContent("#np-where")).toBe(`Projetos ${path.sep} Minha Série`);
    // Each format says where it fits; "Custom" asks for the size.
    expect(await w.textContent("[data-aspect='9:16'] small")).toBe(t("start.use916"));
    await w.click("[data-aspect='custom']");
    expect(await w.isVisible("#np-size")).toBe(true);
    await w.fill("#np-w", "5");
    expect(await w.isDisabled("#np-create")).toBe(true);
    await w.click("[data-aspect='16:9']");
    expect(await w.isVisible("#np-size")).toBe(false);
    // "Start with": Edit with AI unless the empty timeline is chosen.
    expect(await w.getAttribute("[data-start='journey']", "aria-pressed")).toBe("true");
    await w.click("[data-start='timeline']");
    expect(await w.getAttribute("[data-start='timeline']", "aria-pressed")).toBe("true");
    await w.click("#np-create");
    await w.waitForFunction(() => !!window.chrisCut, null, { timeout: 30000 });
    await w.evaluate(() => (window.chrisCut as unknown as { booted: Promise<void> }).booted);
    expect(w.url()).not.toContain("journey=new");
    expect(await w.evaluate(() => document.body.classList.contains("journey"))).toBe(false);
    const made = path.join(parent, "Minha Série", "Minha Série.chris");
    expect(existsSync(made)).toBe(true);
    expect(JSON.parse(await readFile(made, "utf8")).format.aspect).toBe("16:9");
    expect(JSON.parse(await readFile(path.join(dir, "settings", "desktop.json"), "utf8"))).toMatchObject({ projectsDir: parent, recent: [made, file] });

    // The same name again: nothing is overwritten, the page offers to open the existing one.
    await w.evaluate(() => void (window.chrisDesktop as unknown as { showStart(): Promise<void> }).showStart()).catch(() => {});
    await w.waitForSelector("#recent li button");
    expect(await w.textContent("#recent li .name")).toBe("Minha Série");
    const r = await w.evaluate((p) => (window.chrisDesktop as unknown as { newProject(o: object): Promise<{ error?: string; existing?: string }> }).newProject({ name: "Minha Série", parent: p }), parent);
    expect(r).toEqual({ existing: made, error: t("start.npExists", { name: "Minha Série" }) });
    // The dialog comes back with the last format chosen.
    await w.click("#new");
    await w.waitForSelector("dialog#np[open]");
    expect(await w.getAttribute("[data-aspect='16:9']", "aria-pressed")).toBe("true");
    expect(await w.getAttribute("[data-aspect='9:16']", "aria-pressed")).toBe("false");
    expect(await w.getAttribute("[data-start='timeline']", "aria-pressed")).toBe("true");
    await w.click("#np-cancel");
    // A custom resolution: the size asked for, with the layout of the nearest preset.
    type NewProject = { newProject(o: object): Promise<{ error?: string; existing?: string }> };
    expect(await w.evaluate((p) => (window.chrisDesktop as unknown as NewProject).newProject({ name: "Larga", parent: p, aspect: "custom", width: 10, height: 1080 }), parent)).toEqual({ error: t("start.npBadSize") });
    await w.evaluate((p) => void (window.chrisDesktop as unknown as NewProject).newProject({ name: "Larga", parent: p, aspect: "custom", width: 2560, height: 1080 }), parent).catch(() => {});
    const wide = path.join(parent, "Larga", "Larga.chris");
    await expect.poll(() => existsSync(wide), { timeout: 15000 }).toBe(true);
    expect(JSON.parse(await readFile(wide, "utf8")).format).toMatchObject({ aspect: "16:9", width: 2560, height: 1080 });
    await w.waitForFunction(() => !!window.chrisCut, null, { timeout: 30000 });
    // Without "start", a new project opens in Edit with AI.
    await w.waitForFunction(() => document.body.classList.contains("journey"), null, { timeout: 30000 });
    await w.evaluate(() => void (window.chrisDesktop as unknown as { showStart(): Promise<void> }).showStart()).catch(() => {});
    await w.waitForSelector("#recent li button");
    await w.waitForFunction(() => document.querySelector("#recent li .name")?.textContent === "Larga");
    await w.hover("#recent li");
    await w.click("#recent li .forget");
    await w.waitForFunction(() => document.querySelector("#recent li .name")?.textContent === "Minha Série");
    // Forget it: off the list, the files stay.
    await w.hover("#recent li");
    await w.click("#recent li .forget");
    await w.waitForFunction(() => document.querySelector("#recent li .name")?.textContent === "Exemplo");
    expect(existsSync(made)).toBe(true);
  });
  it("on a scaled display (200%), an animation drawn in a canvas fills the preview before its video is made", async () => {
    if (!existsSync(MAIN)) throw new Error("run `npm run build` first");
    const dir = path.join(ROOT, "test", ".tmp", "desktop-scale");
    await rm(dir, { recursive: true, force: true });
    const anim = path.join(dir, "proj", "animacoes", "cena");
    await mkdir(anim, { recursive: true });
    await mkdir(path.join(dir, "settings"), { recursive: true });
    await writeFile(path.join(dir, "settings", "settings.json"), JSON.stringify({ onboarded: true }));
    await copyFile(require.resolve("gsap/dist/gsap.min.js"), path.join(anim, "gsap.min.js"));
    // A 3D scene's shape: one WebGL canvas the size of the composition (its four quarters in four
    // colours), and a small 2D canvas away from the page's corner.
    await writeFile(
      path.join(anim, "index.html"),
      `<!doctype html><html><head><meta charset="UTF-8"/><script src="gsap.min.js"></script>
<style>html,body{margin:0;width:1080px;height:1920px;overflow:hidden;background:#000}canvas{display:block}#mark{position:absolute;left:440px;top:860px}</style></head>
<body><div id="root" data-composition-id="main" data-start="0" data-duration="2" data-width="1080" data-height="1920">
<canvas id="gl" width="1080" height="1920"></canvas>
<canvas id="mark" width="200" height="200"></canvas>
<script>(function(){var g=document.getElementById("gl").getContext("webgl2",{preserveDrawingBuffer:true,alpha:false});g.enable(g.SCISSOR_TEST);
[[0,960,1,0,0],[540,960,0,0.667,0],[0,0,0,0,1],[540,0,1,0.667,0]].forEach(function(q){g.scissor(q[0],q[1],540,960);g.clearColor(q[2],q[3],q[4],1);g.clear(g.COLOR_BUFFER_BIT)});
var x=document.getElementById("mark").getContext("2d");x.fillStyle="#ffffff";x.fillRect(0,0,200,200)})();</script>
<script>window.__timelines=window.__timelines||{};var tl=gsap.timeline({paused:true});tl.set({},{},2);window.__timelines["main"]=tl;</script>
</div></body></html>`,
    );
    const file = path.join(dir, "proj", "Cena.chris");
    await saveProject(file, {
      format: { aspect: "9:16", width: 1080, height: 1920 },
      assets: [{ id: "cena", type: "hyperframes", path: path.join("animacoes", "cena", "index.html") }],
      tracks: [{ id: "v1" }],
      clips: [{ id: "A", asset: "cena", track: "v1", start: 0 }],
      duration: 2,
    });
    const env = { ...process.env, CHRISCUT_SETTINGS: path.join(dir, "settings", "settings.json"), CHRISCUT_RECURSOS: path.join(dir, "rec"), CHRISCUT_AGENTS_SYSTEM: "0" };
    // A Retina Mac's scaling, then Windows at 125% and at 175% (where the page's size in device
    // pixels is not a whole number of layout units).
    for (const scale of [2, 1.25, 1.75]) {
      app = await electron.launch({ args: [ROOT, "--no-sandbox", `--user-data-dir=${path.join(dir, "profile")}`, `--force-device-scale-factor=${scale}`, file], env });
      const w = await app.firstWindow();
      await w.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 30000 });
      expect(await w.evaluate(() => devicePixelRatio)).toBe(scale);
      // Live even if its video gets ready meanwhile: this is the picture shown before the render.
      await w.evaluate(() => (window.chrisCut.engine.preferLive = true));
      await w.evaluate(() => window.chrisCut.seek(1.0));
      await w.evaluate(() => window.chrisCut.engine.ready());
      expect(await w.evaluate(() => window.chrisCut.engine.liveClips)).toEqual(["A"]);
      const pixel = (x: number, y: number) =>
        w.evaluate(
          ([x, y]) => {
            const c = document.getElementById("preview") as HTMLCanvasElement;
            const k = c.width / 1080;
            const cv = document.createElement("canvas");
            cv.width = c.width;
            cv.height = c.height;
            const ctx = cv.getContext("2d")!;
            ctx.drawImage(c, 0, 0);
            return [...ctx.getImageData(Math.round(x * k), Math.round(y * k), 1, 1).data].slice(0, 3);
          },
          [x, y],
        );
      // The scene fills the frame: each quarter in its place, to the corners (it was drawn at half
      // size, up and left, the rest of the frame empty).
      const quarters: [number, number, number[]][] = [
        [270, 480, [0xff, 0, 0]],
        [810, 480, [0, 0xaa, 0]],
        [270, 1440, [0, 0, 0xff]],
        [810, 1440, [0xff, 0xaa, 0]],
        [20, 20, [0xff, 0, 0]],
        [1060, 20, [0, 0xaa, 0]],
        [20, 1900, [0, 0, 0xff]],
        [1060, 1900, [0xff, 0xaa, 0]],
      ];
      await expect.poll(async () => near(await pixel(810, 1440), [0xff, 0xaa, 0], 12), { timeout: 15_000 }).toBe(true);
      for (const [x, y, color] of quarters) expect(near(await pixel(x, y), color, 12), `${scale}×: scene at ${x},${y}`).toBe(true);
      // The small canvas in the middle (200×200 at 440, 860), not at the page's corner.
      for (const [x, y] of [[460, 880], [620, 880], [460, 1040], [620, 1040]]) expect(near(await pixel(x, y), [0xff, 0xff, 0xff], 12), `${scale}×: mark at ${x},${y}`).toBe(true);
      for (const [x, y] of [[420, 960], [660, 960], [540, 840], [540, 1080], [100, 100]]) expect(near(await pixel(x, y), [0xff, 0xff, 0xff], 40), `${scale}×: no mark at ${x},${y}`).toBe(false);
      // The page is laid out as in the render: devicePixelRatio 1, the composition's size.
      const inner = await w.evaluate(() => {
        const f = (document.querySelector(".live-capture iframe") as HTMLIFrameElement).contentWindow!;
        return { dpr: f.devicePixelRatio, width: f.innerWidth, height: f.innerHeight };
      });
      expect(inner.dpr, `${scale}×`).toBeCloseTo(1, 4);
      expect(inner, `${scale}×`).toMatchObject({ width: 1080, height: 1920 });
      await app.close();
      app = undefined;
    }
  });
});
