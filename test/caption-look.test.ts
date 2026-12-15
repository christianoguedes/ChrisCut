/**
 * Caption look: the line modes (one line, two lines, only the spoken word,
 * re-split by the size), letter spacing (animated CSS and the static ASS),
 * the "Color only" animation, the word in focus pushing its neighbours aside
 * (never over them), "my default" look (saved in the settings, scaled to the
 * frame, used by new projects) and the subtitles inspector (animation menu,
 * size and letter spacing dragged in px, line mode, save/apply my default).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import path from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { makeSample } from "../examples/make-sample.js";
import {
  applyCaptionPreset,
  builtinCaptionStyles,
  CAPTION_RUNTIME,
  captionPresetMatches,
  captionBlocksHtml,
  captionCss,
  captionGroups,
  captionPreset,
  captionRuntimeData,
  defaultCaptionStyle,
} from "../src/core/captions.js";
import { newProject } from "../src/core/project-io.js";
import { buildAss } from "../src/render/ass.js";
import { parseProject, type Project } from "../src/schema/project.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import { UserSettings } from "../src/server/settings.js";
import type { SettingsView } from "../src/server/types.js";
import { fakeAgent } from "./fake-agent.js";
import { freshDir } from "./helpers.js";
import { t } from "../src/i18n/index.js";

const words = (text: string, from = 0, step = 0.3) => text.split(" ").map((w, i) => ({ text: w, start: from + i * step, end: from + i * step + step - 0.02 }));
const SENTENCE = "Universidade Federal de Catalão abre inscrições para o vestibular deste ano";

function project(style: Record<string, unknown> = {}, text = SENTENCE): Project {
  return parseProject({
    format: { aspect: "9:16" },
    subtitles: { style: { ...defaultCaptionStyle(1080, 1920), ...style }, items: [{ start: 0, end: 4, text, words: words(text) }] },
  });
}
const SHORT = "Universidade Federal Goiana abre inscrições hoje";
const phrases = (p: Project) => captionGroups(p).map((g) => g.words.map((w) => w.text).join(" "));

describe("line modes and letter spacing", () => {
  it("one line by default; two lines hold more; 'word' shows only the word being said", () => {
    const one = phrases(project());
    const two = phrases(project({ lines: "two" }));
    const word = phrases(project({ lines: "word" }));
    expect(one.length).toBeGreaterThan(two.length);
    expect(Math.max(...two.map((p) => p.split(" ").length))).toBeGreaterThan(Math.max(...one.map((p) => p.split(" ").length)));
    expect(word).toEqual(SENTENCE.split(" "));
  });

  it("a bigger size or more letter spacing re-splits the phrases (what fits in the width)", () => {
    const base = phrases(project({ wordsPerGroup: 12 }));
    const big = phrases(project({ wordsPerGroup: 12, fontSize: 140 }));
    const spaced = phrases(project({ wordsPerGroup: 12, letterSpacing: 30 }));
    expect(big.length).toBeGreaterThan(base.length);
    expect(spaced.length).toBeGreaterThan(base.length);
  });

  it("letter spacing goes into the animated CSS and the static ASS", () => {
    expect(captionCss(project())).toContain("letter-spacing:-0.5px");
    expect(captionCss(project({ letterSpacing: 4 }))).toContain("letter-spacing:4px");
    const ass = (p: Project) => buildAss(p, 1080, 1920).split("\n").find((l) => l.startsWith("Style:"))!.split(",");
    expect(ass(project({ animation: "none" }))[13]).toBe("0");
    expect(ass(project({ animation: "none", letterSpacing: 3 }))[13]).toBe("3");
  });
});

describe("my default look", () => {
  it("keeps the look without the placement, with sizes relative to the frame", () => {
    const st = project({ fontFamily: "Georgia", fontSize: 100, letterSpacing: 2, animation: "cor", lines: "two", x: 10, y: 20 }).subtitles.style;
    const preset = captionPreset(st, 1080, 1920);
    expect(preset.ref).toBe(1080);
    expect(preset.style).toMatchObject({ fontFamily: "Georgia", fontSize: 100, animation: "cor", lines: "two", backgroundColor: null });
    expect(preset.style).not.toHaveProperty("x");
    // A horizontal 1280×720 project: sizes × 720/1080.
    const out = applyCaptionPreset(preset, 1280, 720);
    expect(out.fontSize).toBeCloseTo(66.7, 1);
    expect(out.letterSpacing).toBeCloseTo(1.3, 1);
    expect(out.fontFamily).toBe("Georgia");
  });

  it("new projects start with it", () => {
    const st = project({ fontFamily: "Georgia", animation: "karaoke", lines: "word", backgroundColor: "#112233" }).subtitles.style;
    const p = parseProject(newProject("x", "16:9", 30, { captionFont: "Arial", captionStyle: captionPreset(st, 1080, 1920) }));
    expect(p.subtitles.style).toMatchObject({ fontFamily: "Georgia", animation: "karaoke", lines: "word", backgroundColor: "#112233" });
    const plain = parseProject(newProject("y", "9:16", 30, { captionFont: "Arial" }));
    expect(plain.subtitles.style).toMatchObject({ fontFamily: "Arial", animation: "palavra", lines: "one" });
  });
});

describe("saved styles (docs/TEXT-JOURNEY.md S3.1, 6.3)", () => {
  it("a style holds everything: the look, the shadow color and (asked for) the position and width", () => {
    const st = project({ shadow: true, shadowColor: "#FF0000", x: 300, y: 1500, maxWidth: 700, align: "left", wordsPerGroup: 12 }).subtitles.style;
    const mine = captionPreset(st, 1080, 1920);
    expect(mine.style.shadowColor).toBe("#FF0000");
    expect(mine.place).toBeUndefined();
    const saved = captionPreset(st, 1080, 1920, undefined, { place: true });
    expect(saved.place).toEqual({ w: 1080, h: 1920, x: 300, y: 1500, maxWidth: 700, align: "left" });
    // Same orientation, another size: scaled. Another orientation: the project keeps its own.
    expect(applyCaptionPreset(saved, 720, 1280)).toMatchObject({ x: 200, y: 1000, maxWidth: 466.7, align: "left", shadowColor: "#FF0000", wordsPerGroup: 12 });
    const wide = applyCaptionPreset(saved, 1920, 1080);
    expect(wide).not.toHaveProperty("x");
    expect(wide).not.toHaveProperty("y");
    // A look saved centred (no x): applying it removes a project's own x.
    const centred = captionPreset(project({ y: 1500 }).subtitles.style, 1080, 1920, undefined, { place: true });
    expect(applyCaptionPreset(centred, 1080, 1920)).toMatchObject({ x: null, y: 1500 });
  });

  it("a style is recognised in the look in use, and a change makes it Custom", () => {
    const st = project({ fontSize: 90, lines: "two", animation: "karaoke", y: 1400 }).subtitles.style;
    const saved = captionPreset(st, 1080, 1920, undefined, { place: true });
    expect(captionPresetMatches(st, saved, 1080, 1920)).toBe(true);
    expect(captionPresetMatches({ ...st, color: "#00FF00" }, saved, 1080, 1920)).toBe(false);
    expect(captionPresetMatches({ ...st, y: 1000 }, saved, 1080, 1920)).toBe(false);
    expect(captionPresetMatches({ ...st, shadowColor: "#FF0000" }, saved, 1080, 1920)).toBe(false);
    // Sizes saved in 9:16 at 1080 still match in 720 × 1280 (rounded).
    const fields = Object.fromEntries(Object.entries(applyCaptionPreset(saved, 720, 1280)).filter(([, v]) => v !== null));
    const small = parseProject({ format: { aspect: "9:16" }, subtitles: { style: { ...st, ...fields } } });
    expect(captionPresetMatches({ ...small.subtitles.style }, saved, 720, 1280)).toBe(true);
    // A custom animation: matched by its name and colors.
    const custom = { ...st, animation: "custom" as const, custom: { name: "Pink", path: "animacoes/legenda/pink.js", colors: { mark: { label: "Mark", value: "#FF00FF" } } } };
    const withCode = captionPreset(custom, 1080, 1920, "function draw(w, u) {}", { place: true });
    expect(withCode.custom?.name).toBe("Pink");
    expect(captionPresetMatches(custom, withCode, 1080, 1920)).toBe(true);
    expect(captionPresetMatches({ ...custom, animation: "palavra" }, withCode, 1080, 1920)).toBe(false);
    expect(captionPresetMatches({ ...custom, custom: { ...custom.custom, colors: { mark: { label: "Mark", value: "#00FF00" } } } }, withCode, 1080, 1920)).toBe(false);
  });

  it("the app ships four styles, named in the app's language; a new project is in 'My style'", () => {
    const b = builtinCaptionStyles();
    expect(b.map((x) => x.id)).toEqual(["mine", "reels", "minimal", "box"]);
    expect(b.map((x) => x.name)).toEqual([t("captionStyle.builtin_mine"), t("captionStyle.builtin_reels"), t("captionStyle.builtin_minimal"), t("captionStyle.builtin_box")]);
    const look = (id: string) => applyCaptionPreset(b.find((x) => x.id === id)!.style, 1080, 1920);
    expect(look("reels")).toMatchObject({ uppercase: true, lines: "word", color: "#FFD400", animation: "subir" });
    expect(look("minimal")).toMatchObject({ lines: "one", animation: "none" });
    expect(look("minimal").outlineWidth as number).toBeLessThan(look("mine").outlineWidth as number);
    expect(look("box")).toMatchObject({ lines: "two", animation: "caixa", backgroundColor: "#000000", backgroundOpacity: 1 });
    // Every built-in look sets every field: applying one never keeps a part of the one before.
    for (const x of b) expect(Object.keys(x.style.style).sort()).toEqual(Object.keys(b[0].style.style).sort());
    const fresh = parseProject(newProject("x", "9:16")).subtitles.style;
    expect(captionPresetMatches(fresh, b[0].style, 1080, 1920)).toBe(true);
    expect(b.slice(1).some((x) => captionPresetMatches(fresh, x.style, 1080, 1920))).toBe(false);
    // The old "my default" becomes "My style"; the settings' font goes into it.
    const old = captionPreset(project({ fontFamily: "Georgia", animation: "cor" }).subtitles.style, 1080, 1920);
    expect(builtinCaptionStyles({ myStyle: old })[0].style).toBe(old);
    expect(builtinCaptionStyles({ captionFont: "Arial" })[0].style.style.fontFamily).toBe("Arial");
  });

  it("a new project started from a saved look takes its position too", () => {
    const st = project({ fontFamily: "Georgia", y: 1500, maxWidth: 800 }).subtitles.style;
    const p = parseProject(newProject("x", "9:16", 30, { captionStyle: captionPreset(st, 1080, 1920, undefined, { place: true }) }));
    expect(p.subtitles.style).toMatchObject({ fontFamily: "Georgia", y: 1500, maxWidth: 800 });
    expect(p.subtitles.style.x).toBeUndefined();
  });
});

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch({ args: ["--enable-blink-features=CanvasDrawElement"] });
});
afterAll(async () => {
  await browser?.close();
});

/** The phrases of a project drawn by the export's animation code at a time; the words' boxes. */
async function wordBoxes(page: Page, p: Project, t: number): Promise<{ text: string; left: number; right: number; top: number; color: string }[]> {
  const groups = captionGroups(p);
  const html = `<style>body{margin:0;width:1080px;height:1920px;position:relative;font-family:sans-serif}${captionCss(p)}</style>${captionBlocksHtml(p, groups, [])}`;
  await page.setContent(html);
  return page.evaluate(
    ({ code, data, t }) => {
      const make = new Function(`${code}\nreturn chrisCaptions;`)() as (d: Document, x: unknown) => (t: number) => void;
      make(document, data)(t);
      return [...document.querySelectorAll<HTMLElement>(".grp")]
        .filter((g) => g.style.visibility === "visible")
        .flatMap((g) => [...g.querySelectorAll<HTMLElement>(".w")])
        .map((w) => {
          const r = w.getBoundingClientRect();
          return { text: w.textContent ?? "", left: r.left, right: r.right, top: w.offsetTop, color: getComputedStyle(w).color };
        });
    },
    { code: CAPTION_RUNTIME, data: captionRuntimeData(p, groups), t },
  );
}

describe("animations drawn by the export's code", () => {
  it("'Word in focus': the word that grows pushes the others aside, never over them", async () => {
    const page = await browser.newPage();
    const p = project({ animation: "foco", emphasisScale: 1.6, wordsPerGroup: 3, fontSize: 40 }, SHORT);
    // "Federal" (the second word) is being said at 0.45 s.
    const boxes = await wordBoxes(page, p, 0.45);
    expect(boxes.map((b) => b.text)).toEqual(["Universidade", "Federal", "Goiana"]);
    for (let i = 1; i < boxes.length; i++) if (boxes[i].top === boxes[i - 1].top) expect(boxes[i].left).toBeGreaterThanOrEqual(boxes[i - 1].right - 0.5);
    await page.close();
  });

  it("'Color only': nothing moves; only the word being said takes the highlight color", async () => {
    const page = await browser.newPage();
    const p = project({ animation: "cor", wordsPerGroup: 3, fontSize: 40, highlightColor: "#FF0000", color: "#FFFFFF" }, SHORT);
    const before = await wordBoxes(page, p, 0.1);
    const during = await wordBoxes(page, p, 0.45);
    expect(during.map((b) => b.color)).toEqual(["rgb(255, 255, 255)", "rgb(255, 0, 0)", "rgb(255, 255, 255)"]);
    expect(during.map((b) => Math.round(b.left))).toEqual(before.map((b) => Math.round(b.left)));
    // When the phrase ends the next one comes in its place.
    const next = await wordBoxes(page, p, 1.0);
    expect(next.map((b) => b.text)).toEqual(["abre", "inscrições", "hoje"]);
    await page.close();
  });
});

describe("subtitles inspector", () => {
  let dir: string;
  let srv: RunningServer;
  let page: Page;
  const errors: string[] = [];
  beforeAll(async () => {
    dir = await freshDir("caption-look");
    const file = await makeSample(path.join(dir, "proj"), { long: false });
    const settings = await new UserSettings(path.join(dir, "user", "settings.json")).load();
    srv = await startServer({ projectFile: file, port: 0, log: false, settings, agentQuery: fakeAgent().query });
    page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
    page.on("pageerror", (e) => errors.push(e.message));
    await page.addInitScript(() => localStorage.setItem("chrisCut.chatOpen", "0"));
    await page.goto(srv.url);
    await page.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 90_000 });
    await page.evaluate(() => window.chrisCut.store.select({ kind: "subtitles" }));
    await page.waitForSelector(".insp select.insp-anim");
  });
  afterAll(async () => {
    await srv?.close();
  });
  const style = () => page.evaluate(() => window.chrisCut.store.project.subtitles.style);

  it("the animation is chosen in the inspector; its parameters and line modes follow", async () => {
    await page.selectOption(".insp select.insp-anim", "cor");
    await expect.poll(async () => (await style()).animation).toBe("cor");
    await page.waitForSelector('.insp [data-param="highlightColor"]');
    await page.click('.insp .cs-lines [data-lines="word"]');
    await expect.poll(async () => (await style()).lines).toBe("word");
    expect(await page.locator(".insp .cs-lines .ib.on").getAttribute("data-lines")).toBe("word");
  });

  it("size and letter spacing are dragged sideways in px (the wheel changes nothing)", async () => {
    const size = page.locator('.insp [data-prop="caption-size"] .sc-in').first();
    const before = (await style()).fontSize;
    await size.hover();
    await page.mouse.wheel(0, -300);
    expect((await style()).fontSize).toBe(before);
    // The panel can be redrawn by the save's echo: wait for the field on screen.
    const boxOf = async () => {
      let b = await size.boundingBox();
      for (let i = 0; !b && i < 50; i++) {
        await page.waitForTimeout(100);
        b = await size.boundingBox();
      }
      return b!;
    };
    const r = await boxOf();
    await page.mouse.move(r.x + r.width / 2, r.y + r.height / 2);
    await page.mouse.down();
    await page.mouse.move(r.x + r.width / 2 + 40, r.y + r.height / 2, { steps: 5 });
    await page.mouse.up();
    await expect.poll(async () => (await style()).fontSize).toBeGreaterThan(before + 30);
    // And back down, past where it was.
    const r2 = await boxOf();
    await page.mouse.move(r2.x + r2.width / 2, r2.y + r2.height / 2);
    await page.mouse.down();
    await page.mouse.move(r2.x + r2.width / 2 - 80, r2.y + r2.height / 2, { steps: 8 });
    await page.mouse.up();
    await expect.poll(async () => (await style()).fontSize).toBeLessThan(before);

    const av = page.locator('.insp [data-prop="caption-size"] .sc-in').nth(1);
    // Typed again if the panel was redrawn under the typing (the save's echo on a busy machine).
    await expect
      .poll(async () => {
        await av.click();
        await av.fill("3");
        await av.press("Enter");
        return (await style()).letterSpacing;
      }, { timeout: 15000, interval: 300 })
      .toBe(3);
  });

  it("☆ saves the look as my default (settings); ↺ applies it back", async () => {
    await page.click(".insp .cs-save-default");
    await expect
      .poll(async () => ((await (await fetch(srv.url + "/api/settings")).json()) as SettingsView).captionStyle?.style.animation)
      .toBe("cor");
    const saved = (await style()).fontSize;
    await page.selectOption(".insp select.insp-anim", "karaoke");
    await expect.poll(async () => (await style()).animation).toBe("karaoke");
    await page.click(".insp .cs-use-default");
    await expect.poll(async () => (await style()).animation).toBe("cor");
    expect((await style()).fontSize).toBe(saved);
    expect((await style()).letterSpacing).toBe(3);
  });

  it("a look a project could not hold is refused", async () => {
    const r = await fetch(srv.url + "/api/settings", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ captionStyle: { ref: 1080, style: { animation: "nope" } } }) });
    expect(r.status).toBe(400);
  });

  it("no errors in the page", () => {
    expect(errors).toEqual([]);
  });
});

/** For the panel's pixel-free checks: the spoken word goes up on a box of its declared color. */
const LIFT = `function draw(w, u) {
  return w.current ? { y: -40, backgroundColor: w.colors.mark, color: "#FFFFFF" } : {};
}
`;

/**
 * The caption style panel of the Text workspace (S3.1 to S3.4), mounted in the
 * running app over its own project (P10 mounts it in the Captions step): the
 * panel's module is bundled on its own and given the app's store.
 */
describe("caption style panel (S3)", () => {
  let dir: string;
  let srv: RunningServer;
  let page: Page;
  const errors: string[] = [];
  const settingsNow = async () => (await (await fetch(srv.url + "/api/settings")).json()) as SettingsView;
  const style = () => page.evaluate(() => window.chrisCut.store.project.subtitles.style);
  const card = (id: string) => page.locator(`#csp-host [data-act="cap-preset"][data-id="${id}"]`);
  const applied = () => page.locator('#csp-host [data-act="cap-preset"].on').getAttribute("data-id");

  beforeAll(async () => {
    dir = await freshDir("caption-look-panel");
    const file = await makeSample(path.join(dir, "proj"), { long: false });
    const settings = await new UserSettings(path.join(dir, "user", "settings.json")).load();
    srv = await startServer({ projectFile: file, port: 0, log: false, settings, agentQuery: fakeAgent().query });
    const { build } = await import("esbuild");
    const ROOT = path.resolve(import.meta.dirname, "..");
    const out = await build({
      stdin: {
        contents: `import { captionStylePanel } from "./web/src/ui/caption-style.ts";
import { setCaptionDefaults, lastOrDefaultCaptionStyle } from "./web/src/caption-defaults.ts";
import { setCustomCaptionState } from "./web/src/engine/subtitles.ts";
window.__csp = { captionStylePanel, setCaptionDefaults, lastOrDefaultCaptionStyle, setCustomCaptionState };`,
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
    page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("dialog", (d) => void d.accept());
    await page.addInitScript(() => localStorage.setItem("chrisCut.chatOpen", "0"));
    await page.goto(srv.url);
    await page.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 90_000 });
    for (const f of out.outputFiles) {
      if (f.path.endsWith(".css")) await page.addStyleTag({ content: f.text });
      else await page.addScriptTag({ content: f.text });
    }
    // The panel over the app, wired to its store like the Captions step: one store.apply per change.
    await page.evaluate(async () => {
      const w = window as unknown as Record<string, unknown> & { __csp: Record<string, (...a: unknown[]) => unknown> };
      const s = w.__csp;
      const store = window.chrisCut.store;
      s.setCaptionDefaults(await (await fetch("/api/settings")).json());
      w.__hover = [];
      w.__fonts = [];
      w.__msgs = [];
      w.__applies = 0;
      const host = document.createElement("div");
      host.id = "csp-host";
      Object.assign(host.style, { position: "fixed", left: "0", top: "0", width: "900px", height: "100vh", overflow: "auto", zIndex: "500", background: "var(--panel)", padding: "16px", boxSizing: "border-box" });
      document.body.append(host);
      const change = (patch: Record<string, unknown>) => {
        const next = structuredClone(store.project);
        for (const [k, v] of Object.entries(patch)) {
          if (v === undefined) delete (next.subtitles.style as Record<string, unknown>)[k];
          else (next.subtitles.style as Record<string, unknown>)[k] = v;
        }
        w.__applies = (w.__applies as number) + 1;
        store.apply(next);
      };
      const mount = () => {
        s.setCustomCaptionState((store as unknown as { snapshot: { captionAnimation?: unknown } }).snapshot.captionAnimation);
        host.replaceChildren(
          s.captionStylePanel(store.project.subtitles.style, change, {
            frame: { width: 1080, height: 1920 },
            message: (m: string) => (w.__msgs as string[]).push(m),
            previewAnimation: (id: string | null) => (w.__hover as (string | null)[]).push(id),
            previewFont: (f: string | null) => (w.__fonts as (string | null)[]).push(f),
            sample: () => "muito mais fácil",
            style: () => store.project.subtitles.style,
          }) as HTMLElement,
        );
      };
      (store as unknown as { on(fn: (r: string) => void): void }).on((r) => (r === "project" || r === "history") && mount());
      mount();
    });
    await page.waitForSelector("#csp-host .csp");
  });
  afterAll(async () => {
    await page?.close();
    await srv?.close();
  });

  it("four sections in order; the four built-in styles, 'My style' the default", async () => {
    expect(await page.locator("#csp-host .csp-sec").evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.sec))).toEqual(["styles", "lines", "animation", "text"]);
    expect(await page.locator("#csp-host .csp-h").allTextContents()).toEqual([t("captionStyle.myStyles"), t("captionStyle.linesHead"), t("captionStyle.animation"), t("captionStyle.text")]);
    for (const act of ["cap-save", "cap-default", "cap-manage"]) expect(await page.locator(`#csp-host [data-act="${act}"]`).count()).toBe(1);
    expect(await page.locator("#csp-host [data-act=cap-preset]:not([data-id=custom])").evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.id))).toEqual(["mine", "reels", "minimal", "box"]);
    expect(await card("mine").locator(".csp-badge").textContent()).toContain(t("captionStyle.defaultBadge"));
    expect(await card("reels").locator(".csp-badge").count()).toBe(0);
    // Opening a project writes no last look (only a change does).
    await page.waitForTimeout(1200);
    expect((await settingsNow()).captionStyleLast).toBeUndefined();
  });

  it("clicking a style applies it (one undo); the look in use that matches none is 'Custom', first and applied", async () => {
    await card("mine").click();
    await expect.poll(applied).toBe("mine");
    expect(await card("custom").count()).toBe(0);
    const before = await style();
    await card("reels").click();
    await expect.poll(applied).toBe("reels");
    expect(await style()).toMatchObject({ uppercase: true, lines: "word", color: "#FFD400", animation: "subir" });
    await page.evaluate(() => window.chrisCut.store.undo());
    await expect.poll(applied).toBe("mine");
    expect(await style()).toEqual(before);
    // A change of any field: Custom.
    await page.locator('#csp-host [data-act="cap-color"] input').fill("#00ff88");
    await expect.poll(async () => (await style()).color).toBe("#00FF88");
    await expect.poll(applied).toBe("custom");
    expect(await page.locator("#csp-host [data-act=cap-preset]").first().getAttribute("data-id")).toBe("custom");
  });

  it("the last look is remembered (D2), with its position, and is where the Text workspace starts", async () => {
    await expect.poll(async () => (await settingsNow()).captionStyleLast?.style.color, { timeout: 10000 }).toBe("#00FF88");
    await page.evaluate(() => {
      const p = structuredClone(window.chrisCut.store.project);
      p.subtitles.style.y = 1500;
      window.chrisCut.store.apply(p);
    });
    await expect.poll(async () => (await settingsNow()).captionStyleLast?.place?.y, { timeout: 10000 }).toBe(1500);
    const start = await page.evaluate(() => {
      const w = window as unknown as { __csp: { setCaptionDefaults(v: unknown): void; lastOrDefaultCaptionStyle(w: number, h: number): Record<string, unknown> } };
      return fetch("/api/settings")
        .then((r) => r.json())
        .then((v) => (w.__csp.setCaptionDefaults(v), w.__csp.lastOrDefaultCaptionStyle(1080, 1920)));
    });
    expect(start).toMatchObject({ color: "#00FF88", y: 1500 });
  });

  it("Save as style: a name in a new card; the style holds everything, a custom animation (with its code) and the position too", async () => {
    // A custom animation made by the assistant, written into the project.
    await page.evaluate(async (code) => {
      const r = await (await fetch("/api/caption-animation", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "Pink lift", code, colors: { mark: { label: "Mark", value: "#FF2D95" } } }) })).json();
      const p = structuredClone(window.chrisCut.store.project);
      Object.assign(p.subtitles.style, { animation: "custom", custom: r.custom, x: 400, y: 1450, maxWidth: 700, shadowColor: "#2233FF" });
      window.chrisCut.store.apply(p);
    }, LIFT);
    await expect.poll(() => page.evaluate(() => (window.chrisCut.store as unknown as { snapshot: { captionAnimation?: { code?: string } } }).snapshot.captionAnimation?.code)).toBe(LIFT);
    await page.evaluate(() => window.chrisCut.store.apply(structuredClone(window.chrisCut.store.project)));
    await expect.poll(applied).toBe("custom");
    await page.click('#csp-host [data-act="cap-save"]');
    const name = page.locator("#csp-host .csp-name-in");
    await name.fill("Pink");
    await name.press("Enter");
    await expect.poll(async () => (await settingsNow()).captionStyles?.length).toBe(5);
    const saved = (await settingsNow()).captionStyles![4];
    expect(saved).toMatchObject({ name: "Pink", style: { custom: { name: "Pink lift", code: LIFT }, place: { x: 400, y: 1450, maxWidth: 700 }, style: { animation: "custom", shadowColor: "#2233FF", color: "#00FF88" } } });
    await expect.poll(applied).toBe(saved.id);
    expect(await card("custom").count()).toBe(0);
    // Another style, then back: everything comes back (the animation file is written again).
    await card("box").click();
    await expect.poll(async () => (await style()).animation).toBe("caixa");
    expect((await style()).x).toBe(400);
    await card(saved.id).click();
    await expect.poll(async () => (await style()).animation).toBe("custom");
    expect(await style()).toMatchObject({ x: 400, y: 1450, maxWidth: 700, shadowColor: "#2233FF", color: "#00FF88", custom: { name: "Pink lift" } });
    await expect.poll(applied).toBe(saved.id);
  });

  it("Make default, then Rename or delete (the menu acts on the applied style; the default moves when it goes)", async () => {
    const id = (await settingsNow()).captionStyles![4].id;
    await page.click('#csp-host [data-act="cap-default"]');
    await expect.poll(async () => (await settingsNow()).captionStyleDefault).toBe(id);
    expect((await settingsNow()).captionStyle).toMatchObject({ custom: { name: "Pink lift" } });
    await expect.poll(() => card(id).locator(".csp-badge").count()).toBe(1);
    await page.click('#csp-host [data-act="cap-manage"]');
    await page.locator(".ctx-menu .ctx-item", { hasText: t("captionStyle.rename") }).click();
    const name = page.locator("#csp-host .csp-name-in");
    await name.fill("Pink 2");
    await name.press("Enter");
    await expect.poll(async () => (await settingsNow()).captionStyles![4].name).toBe("Pink 2");
    await page.click('#csp-host [data-act="cap-manage"]');
    await page.locator(".ctx-menu .ctx-item", { hasText: t("captionStyle.delete") }).click();
    await expect.poll(async () => (await settingsNow()).captionStyles?.length).toBe(4);
    expect((await settingsNow()).captionStyleDefault).toBe("mine");
    await expect.poll(applied).toBe("custom");
    await expect.poll(() => page.locator('#csp-host [data-act="cap-manage"]').isDisabled()).toBe(true);
  });

  it("lines and words per line (Automatic = 12)", async () => {
    await page.click('#csp-host .cs-line-card[data-lines="two"]');
    await expect.poll(async () => (await style()).lines).toBe("two");
    await page.click('#csp-host [data-act="cap-words"] [data-words="3"]');
    await expect.poll(async () => (await style()).wordsPerGroup).toBe(3);
    await page.click('#csp-host [data-act="cap-words"] [data-words="auto"]');
    await expect.poll(async () => (await style()).wordsPerGroup).toBe(12);
    expect(await page.locator('#csp-host [data-act="cap-words"] .on').getAttribute("data-words")).toBe("auto");
  });

  it("hovering an animation card plays it on the preview and changes nothing in the project; a click selects it", async () => {
    const before = await page.evaluate(() => JSON.stringify(window.chrisCut.store.project));
    const applies = await page.evaluate(() => (window as unknown as { __applies: number }).__applies);
    await page.hover('#csp-host .cs-anim-card[data-anim="karaoke"]');
    await page.hover('#csp-host .cs-anim-card[data-anim="foco"]');
    await page.mouse.move(1200, 900);
    expect(await page.evaluate(() => (window as unknown as { __hover: unknown[] }).__hover)).toEqual(["karaoke", null, "foco", null]);
    // The card itself animates while hovered.
    await page.hover('#csp-host .cs-anim-card[data-anim="karaoke"]');
    expect(await page.locator('#csp-host .cs-anim-card[data-anim="karaoke"] .cs-anim-txt i').first().evaluate((e) => getComputedStyle(e).animationName)).toBe("csp-fill");
    await page.mouse.move(1200, 900);
    expect(await page.evaluate(() => JSON.stringify(window.chrisCut.store.project))).toBe(before);
    expect(await page.evaluate(() => (window as unknown as { __applies: number }).__applies)).toBe(applies);
    await page.click('#csp-host .cs-anim-card[data-anim="karaoke"]');
    await expect.poll(async () => (await style()).animation).toBe("karaoke");
    // The last card is "Ask the AI" (dashed, plus).
    const last = page.locator("#csp-host .cs-anim-card").last();
    expect(await last.getAttribute("data-anim")).toBe("ask");
    expect(await last.textContent()).toContain(t("captionCustom.askNew"));
  });

  it("the font menu: each font with the caption's own text; hovering previews it; a click picks it", async () => {
    await page.click('#csp-host [data-act="cap-font"]');
    await page.waitForSelector("#csp-host .csp-fontpop .fp-item");
    expect(await page.locator("#csp-host .csp-fontpop .fp-sample").first().textContent()).toBe("muito mais fácil");
    const item = page.locator('#csp-host .csp-fontpop .fp-item[data-font="Work Sans"]');
    await item.hover();
    expect(await page.evaluate(() => (window as unknown as { __fonts: unknown[] }).__fonts)).toContain("Work Sans");
    await page.locator("#csp-host .csp-fontpop .fp-search").fill("Verdana");
    await page.locator('#csp-host .csp-fontpop .fp-item[data-font="Verdana"]').click();
    await expect.poll(async () => (await style()).fontFamily).toBe("Verdana");
    expect(await page.locator("#csp-host .csp-fontpop").count()).toBe(0);
    expect(await page.locator('#csp-host [data-act="cap-font"] .csp-font-name').evaluate((e) => (e as HTMLElement).style.fontFamily)).toContain("Verdana");
  });

  it("the switches show their options when on; off and on again restores the previous values", async () => {
    const row = (act: string) => page.locator(`#csp-host [data-switch="${act}"]`);
    // Outline.
    await page.evaluate(() => {
      const p = structuredClone(window.chrisCut.store.project);
      Object.assign(p.subtitles.style, { outlineWidth: 7.5, outlineColor: "#112233" });
      window.chrisCut.store.apply(p);
    });
    await expect.poll(() => row("cap-outline").locator(".csp-swatch").count()).toBe(1);
    expect(await row("cap-outline").locator(".cs-outline-w").count()).toBe(1);
    await page.click('#csp-host [data-act="cap-outline"]');
    await expect.poll(async () => (await style()).outlineWidth).toBe(0);
    expect(await row("cap-outline").locator(".csp-swatch").count()).toBe(0);
    expect(await page.locator('#csp-host [data-act="cap-outline"]').getAttribute("aria-checked")).toBe("false");
    await page.click('#csp-host [data-act="cap-outline"]');
    await expect.poll(async () => (await style()).outlineWidth).toBe(7.5);
    expect((await style()).outlineColor).toBe("#112233");
    // Background box: its color and opacity come back.
    await page.click('#csp-host [data-act="cap-box"]');
    await expect.poll(async () => (await style()).backgroundColor).toBe("#000000");
    await row("cap-box").locator("input[type=color]").fill("#334455");
    await expect.poll(async () => (await style()).backgroundColor).toBe("#334455");
    await row("cap-box").locator("input[type=range]").fill("40");
    await expect.poll(async () => (await style()).backgroundOpacity).toBe(0.4);
    // A box draws no shadow: the shadow switch is off and cannot be used.
    expect(await page.locator('#csp-host [data-act="cap-shadow"]').isDisabled()).toBe(true);
    await page.click('#csp-host [data-act="cap-box"]');
    await expect.poll(async () => (await style()).backgroundColor).toBeUndefined();
    await page.click('#csp-host [data-act="cap-box"]');
    await expect.poll(async () => (await style()).backgroundColor).toBe("#334455");
    expect((await style()).backgroundOpacity).toBe(0.4);
    await page.click('#csp-host [data-act="cap-box"]');
    // Shadow: its color.
    await page.evaluate(() => {
      const p = structuredClone(window.chrisCut.store.project);
      p.subtitles.style.shadow = true;
      window.chrisCut.store.apply(p);
    });
    await expect.poll(() => row("cap-shadow").locator("input[type=color]").count()).toBe(1);
    await row("cap-shadow").locator("input[type=color]").fill("#ff0000");
    await expect.poll(async () => (await style()).shadowColor).toBe("#FF0000");
    await page.click('#csp-host [data-act="cap-shadow"]');
    await expect.poll(async () => (await style()).shadow).toBe(false);
    expect(await row("cap-shadow").locator("input[type=color]").count()).toBe(0);
    await page.click('#csp-host [data-act="cap-shadow"]');
    await expect.poll(async () => (await style()).shadow).toBe(true);
    expect((await style()).shadowColor).toBe("#FF0000");
    // Upper case: no options.
    await page.click('#csp-host [data-act="cap-upper"]');
    await expect.poll(async () => (await style()).uppercase).toBe(true);
    expect(await row("cap-upper").locator("input").count()).toBe(0);
  });

  it("no errors in the page", () => {
    expect(errors).toEqual([]);
  });
});
