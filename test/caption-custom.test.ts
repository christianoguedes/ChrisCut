/**
 * Custom caption animations made by the assistant ("✦ <name> · AI"): the
 * checks of the code (refused before anything is written), the file in the
 * project's animations/captions folder, "my default" carrying it, the
 * runtime drawing it in the captions page (and falling back to still text
 * when the code fails), the `set_caption_animation` tool with the fake agent,
 * the inspector's basic adjustments, and the export and the preview showing
 * the same frame.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { copyFile, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { chromium, type Browser, type Page } from "playwright";
import { makeSample } from "../examples/make-sample.js";
import { checkCustomCaptionCode, checkCustomCaptionColors, MAX_CUSTOM_CAPTION_BYTES } from "../src/core/caption-custom.js";
import { CustomCaptionError, readCustomCaption, writeCustomCaption } from "../src/core/caption-custom-file.js";
import { captionPreset, captionsHtml, defaultCaptionStyle } from "../src/core/captions.js";
import { ffmpegPath } from "../src/core/ffmpeg.js";
import { createProjectFolder, loadProject } from "../src/core/project-io.js";
import { ProbeCache } from "../src/core/probe.js";
import { render } from "../src/render/render.js";
import { parseProject, type Project } from "../src/schema/project.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import { UserSettings } from "../src/server/settings.js";
import type { ProjectSnapshot, SettingsView } from "../src/server/types.js";
import { t } from "../src/i18n/index.js";
import { fakeAgent } from "./fake-agent.js";
import { freshDir, near, openTextMode } from "./helpers.js";

const require = createRequire(import.meta.url);

/** The example of the skill: the spoken word glows in the declared "glow" color. */
const NEON = `// Neon: the spoken word glows.
function draw(w, u) {
  var on = w.current ? u.clamp((w.t - w.start) / 0.12) : 0;
  return {
    opacity: w.t < w.start ? 0.6 : 1,
    color: u.mix(w.color, "#F3E8FF", on),
    textShadow: on > 0 ? "0 0 " + 8 * w.k + "px " + w.colors.glow + ", 0 0 " + 22 * w.k + "px " + w.colors.glow : "",
    scale: 1 + 0.08 * on,
  };
}
function css(o) { return ".w{letter-spacing:" + 1 * o.k + "px;top:0}"; }
`;

/** For the pixel tests: the spoken word goes up 60 px on a pink box. */
const LIFT = `function draw(w, u) {
  return w.current ? { y: -60, backgroundColor: w.colors.mark, color: "#FFFFFF" } : {};
}
`;

const words = (text: string, from: number, step: number) => text.split(" ").map((w, i) => ({ text: w, start: from + i * step, end: from + i * step + step - 0.02 }));

describe("checks of the code (never run on the server)", () => {
  it("accepts a draw(w, u) function, with words like 'top' in strings and 'with' in comments", () => {
    expect(checkCustomCaptionCode(NEON)).toBeNull();
    expect(checkCustomCaptionCode("// works with any font\nfunction draw(w) { return { color: 'red' }; }")).toBeNull();
  });

  it.each([
    ["fetch", "function draw(w){ fetch('x'); return {}; }"],
    ["window", "function draw(w){ window.x = 1; return {}; }"],
    ["require", "function draw(w){ require('fs'); return {}; }"],
    ["import", "import fs from 'fs'; function draw(w){ return {}; }"],
    ["Function", "function draw(w){ return new Function('return 1')(); }"],
    ["constructor", "function draw(w){ return [][\"constructor\"]; }"],
    ["random", "function draw(w){ return { opacity: Math.random() }; }"],
    ["Date", "function draw(w){ return { opacity: Date.now() % 2 }; }"],
    ["setTimeout", "function draw(w){ setTimeout(function(){}, 1); return {}; }"],
    ["self", "function draw(w){ return self; }"],
    ["<script", "function draw(w){ return { color: '</script>' }; }"],
    ["\\u", "function draw(w){ return f\\u0065tch; }"],
  ])("refuses %s", (word, code) => {
    expect(checkCustomCaptionCode(code)).toBe(t("captionCustom.forbidden", { word: word === "\\u" ? "\\u / \\x" : word }));
  });

  it("refuses loading anything, no draw(), empty and too big", () => {
    expect(checkCustomCaptionCode("function draw(w){ return { backgroundColor: 'url(x.png)' }; }")).toBe(t("captionCustom.network"));
    expect(checkCustomCaptionCode("function css(o){ return '@import \"a.css\";'; } function draw(w){ return {}; }")).toBe(t("captionCustom.network"));
    expect(checkCustomCaptionCode("function paint(w){ return {}; }")).toBe(t("captionCustom.noDraw"));
    expect(checkCustomCaptionCode("  ")).toBe(t("captionCustom.empty"));
    expect(checkCustomCaptionCode(`function draw(w){ return {}; }\n//${"x".repeat(MAX_CUSTOM_CAPTION_BYTES)}`)).toBe(t("captionCustom.tooBig", { kb: 64 }));
  });

  it("checks the declared colors", () => {
    expect(checkCustomCaptionColors({ glow: { label: "Glow", value: "#B48CFF" } })).toBeNull();
    expect(checkCustomCaptionColors({ glow: { label: "Glow", value: "purple" } })).toBe(t("captionCustom.badColor", { id: "glow" }));
    expect(checkCustomCaptionColors({ "1x": { label: "x", value: "#000000" } })).toBe(t("captionCustom.badColor", { id: "1x" }));
  });
});

describe("the file in the project", () => {
  let dir: string;
  beforeAll(async () => {
    dir = await freshDir("caption-custom-files");
  });

  it("is written in <animations>/<captions>/ (named in the app's language); the same name keeps the same file", async () => {
    const c = await writeCustomCaption(dir, { name: "Neon roxo", code: NEON, colors: { glow: { label: "Glow", value: "#B48CFF" } } });
    expect(c).toEqual({ name: "Neon roxo", path: "animations/captions/neon-roxo.js", colors: { glow: { label: "Glow", value: "#B48CFF" } } });
    expect(await readFile(path.join(dir, "animations", "captions", "neon-roxo.js"), "utf8")).toBe(NEON);
    const again = await writeCustomCaption(dir, { name: "Neon roxo", code: NEON.replace("0.12", "0.2") }, c);
    expect(again.path).toBe(c.path);
    // Only the colors change: the file stays.
    const colors = await writeCustomCaption(dir, { name: "Neon roxo", colors: { glow: { label: "Glow", value: "#00FF00" } } }, again);
    expect(colors).toMatchObject({ path: c.path, colors: { glow: { value: "#00FF00" } } });
    expect(readCustomCaption(dir, colors).code).toContain("0.2");
  });

  it("refuses a syntax error or forbidden code, writing nothing", async () => {
    await expect(writeCustomCaption(dir, { name: "Broken", code: "function draw(w) { return { ; }" })).rejects.toThrow(CustomCaptionError);
    await expect(writeCustomCaption(dir, { name: "Broken", code: "function draw(w) { return { ; }" })).rejects.toThrow(/syntax error/);
    await expect(writeCustomCaption(dir, { name: "Spy", code: "function draw(w) { fetch('http://x'); return {}; }" })).rejects.toThrow(CustomCaptionError);
    expect(existsSync(path.join(dir, "animations", "captions", "broken.js"))).toBe(false);
    expect(existsSync(path.join(dir, "animations", "captions", "spy.js"))).toBe(false);
  });

  it("a file changed by hand into something forbidden is not used (still text), and a path out of the project neither", async () => {
    await writeFile(path.join(dir, "animations", "captions", "neon-roxo.js"), "function draw(w){ document.title = 'x'; return {}; }");
    expect(readCustomCaption(dir, { name: "Neon roxo", path: "animations/captions/neon-roxo.js" })).toEqual({ error: t("captionCustom.forbidden", { word: "document" }) });
    expect(readCustomCaption(dir, { name: "x", path: "../x.js" }).error).toBe(t("captionCustom.badPath"));
  });

  it("the schema refuses a path outside the project", () => {
    expect(() => parseProject({ subtitles: { style: { animation: "custom", custom: { name: "x", path: "../x.js" } } } })).toThrow();
    expect(() => parseProject({ subtitles: { style: { animation: "custom", custom: { name: "x", path: "/etc/x.js" } } } })).toThrow();
    expect(parseProject({ subtitles: { style: { animation: "custom", custom: { name: "x", path: "animations/captions/x.js" } } } }).subtitles.style.custom?.name).toBe("x");
  });

  it("'my default' carries the animation with its code; a new project gets the file", async () => {
    const style = parseProject({
      subtitles: { style: { ...defaultCaptionStyle(1080, 1920), animation: "custom", custom: { name: "Neon", path: "animations/captions/neon.js", colors: { glow: { label: "Glow", value: "#B48CFF" } } } } },
    }).subtitles.style;
    const preset = captionPreset(style, 1080, 1920, NEON);
    expect(preset.style.animation).toBe("custom");
    expect(preset.custom).toEqual({ name: "Neon", code: NEON, colors: { glow: { label: "Glow", value: "#B48CFF" } } });
    // Without the code it cannot travel: the default animation instead.
    expect(captionPreset(style, 1080, 1920).style.animation).toBe("palavra");
    const r = await createProjectFolder(dir, "Novo", "16:9", { captionStyle: preset });
    if (!("file" in r)) throw new Error("existing");
    const lp = await loadProject(r.file);
    expect(lp.project.subtitles.style).toMatchObject({ animation: "custom", custom: { name: "Neon", path: "animations/captions/neon.js" } });
    expect(await readFile(path.join(r.dir, "animations", "captions", "neon.js"), "utf8")).toBe(NEON);
  });
});

describe("the runtime draws it in the captions page", () => {
  let browser: Browser;
  let dir: string;
  const errors: string[] = [];
  beforeAll(async () => {
    browser = await chromium.launch();
    dir = await freshDir("caption-custom-runtime");
    await copyFile(require.resolve("gsap/dist/gsap.min.js"), path.join(dir, "gsap.min.js"));
  });
  afterAll(async () => {
    await browser?.close();
  });

  function project(extra: Record<string, unknown> = {}): Project {
    return parseProject({
      format: { aspect: "9:16" },
      subtitles: {
        style: {
          ...defaultCaptionStyle(1080, 1920),
          animation: "custom",
          custom: { name: "Neon", path: "animations/captions/neon.js", colors: { glow: { label: "Glow", value: "#00FF00" } } },
          ...extra,
        },
        items: [{ start: 0, end: 2, text: "Bom dia Catalão", words: words("Bom dia Catalão", 0, 0.5) }],
      },
    });
  }

  /** The composition (as exported) at time t: each word's computed color, text shadow, opacity and transform. */
  async function wordsAt(p: Project, code: string | undefined, tt: number, name: string) {
    const file = path.join(dir, `${name}.html`);
    await writeFile(file, captionsHtml(p, { duration: 3, gsapUrl: "gsap.min.js", fonts: [], customCode: code }));
    const page: Page = await browser.newPage();
    page.on("pageerror", (e) => errors.push(`${name}: ${e.message}`));
    await page.goto(pathToFileURL(file).href);
    await page.waitForFunction(() => !!(window as unknown as { __timelines?: Record<string, unknown> }).__timelines?.main);
    const out = await page.evaluate((at) => {
      (window as unknown as { __timelines: Record<string, { seek(t: number, s: boolean): void }> }).__timelines.main.seek(at, false);
      return [...document.querySelectorAll<HTMLElement>("#g0 .w")].map((w) => {
        const cs = getComputedStyle(w);
        return { text: w.textContent, color: cs.color, shadow: cs.textShadow, opacity: cs.opacity, transform: w.style.transform };
      });
    }, tt);
    const extraCss = await page.evaluate(() => document.getElementById("cx")?.textContent ?? null);
    await page.close();
    return { words: out, extraCss };
  }

  it("the spoken word takes the look draw() gives it, with the declared color and the extra CSS", async () => {
    const { words: ws, extraCss } = await wordsAt(project(), NEON, 0.75, "neon");
    expect(ws.map((w) => w.text)).toEqual(["Bom", "dia", "Catalão"]);
    expect(ws[1].shadow).toContain("rgb(0, 255, 0)");
    expect(ws[1].transform).toContain("scale(1.08");
    expect(ws[0].shadow).not.toContain("rgb(0, 255, 0)");
    expect(ws[2].opacity).toBe("0.6");
    expect(extraCss).toBe(".w{letter-spacing:1px;top:0}");
  });

  it("a draw() that throws draws still text instead (the export goes on)", async () => {
    const throwing = "function draw(w, u) { if (w.t > 0.6) throw new Error('boom'); return { opacity: 0.3 }; }";
    const { words: ws } = await wordsAt(project(), throwing, 0.75, "throwing");
    expect(ws.map((w) => [w.opacity, w.transform])).toEqual([["1", ""], ["1", ""], ["1", ""]]);
    expect(ws[1].color).toBe("rgb(255, 255, 255)");
  });

  it("code that does not even parse (changed by hand) also gives still text, and the page works", async () => {
    const { words: ws } = await wordsAt(project(), "function draw(w) { return { ; }", 0.75, "syntax");
    expect(ws.map((w) => w.opacity)).toEqual(["1", "1", "1"]);
    // Without code at all, the same.
    const none = await wordsAt(project(), undefined, 0.75, "nocode");
    expect(none.words.map((w) => w.opacity)).toEqual(["1", "1", "1"]);
    expect(none.extraCss).toBeNull();
  });

  it("letters: true splits the words; draw() types them", async () => {
    const typing = "function draw(w, u) { return { letters: u.clamp((w.t - w.start) / 0.4) }; }";
    const file = path.join(dir, "typing.html");
    await writeFile(file, captionsHtml(project({ custom: { name: "Type", path: "animations/captions/type.js", letters: true } }), { duration: 3, gsapUrl: "gsap.min.js", fonts: [], customCode: typing }));
    const page = await browser.newPage();
    await page.goto(pathToFileURL(file).href);
    await page.waitForFunction(() => !!(window as unknown as { __timelines?: Record<string, unknown> }).__timelines?.main);
    const shown = await page.evaluate(() => {
      (window as unknown as { __timelines: Record<string, { seek(t: number, s: boolean): void }> }).__timelines.main.seek(1.3, false);
      return [...document.querySelectorAll<HTMLElement>("#g0w2 .c")].map((c) => c.style.visibility);
    });
    await page.close();
    // "Catalão" (7 letters) starts at 1.0 s: three quarters typed at 1.3 s.
    expect(shown.filter((v) => v === "visible").length).toBe(5);
    expect(shown.length).toBe(7);
  });

  it("no page errors escape (only the parse error of the broken code, which the page survives)", () => {
    expect(errors.filter((e) => !e.startsWith("syntax:"))).toEqual([]);
  });
});

/** RGB pixels of a region of an image (optionally scaled first). */
function region(file: string, x: number, y: number, w: number, h: number, pre = ""): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const p = spawn(ffmpegPath(), ["-v", "error", "-i", file, "-frames:v", "1", "-vf", `${pre}crop=${w}:${h}:${x}:${y},format=rgb24`, "-f", "rawvideo", "-"]);
    const chunks: Buffer[] = [];
    p.stdout.on("data", (d: Buffer) => chunks.push(d));
    p.on("close", (code) => (code === 0 ? resolve(Buffer.concat(chunks)) : reject(new Error(`ffmpeg ${code}`))));
  });
}
const PINK = [0xff, 0x2b, 0xd6];
function pinkBox(buf: Buffer, w: number): { left: number; right: number; top: number; bottom: number; n: number } {
  const b = { left: Infinity, right: -1, top: Infinity, bottom: -1, n: 0 };
  for (let i = 0; i + 2 < buf.length; i += 3) {
    if (!near([buf[i], buf[i + 1], buf[i + 2]], PINK, 30)) continue;
    const px = (i / 3) % w;
    const py = Math.floor(i / 3 / w);
    b.n++;
    b.left = Math.min(b.left, px);
    b.right = Math.max(b.right, px);
    b.top = Math.min(b.top, py);
    b.bottom = Math.max(b.bottom, py);
  }
  return b;
}

describe("in the editor: the assistant's tool, the inspector, export == preview", () => {
  let dir: string;
  let srv: RunningServer;
  let browser: Browser;
  let page: Page;
  const agent = fakeAgent();
  const errors: string[] = [];
  const snap = async () => (await (await fetch(srv.url + "/api/project")).json()) as ProjectSnapshot;
  const chat = async (text: string) => {
    const n = agent.results.length;
    // The turn before may still be ending (its tools answered first): a message sent then is refused.
    await expect.poll(async () => ((await (await fetch(srv.url + "/api/chat")).json()) as { busy: boolean }).busy, { timeout: 20000 }).toBe(false);
    expect((await fetch(srv.url + "/api/chat", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text }) })).status).toBe(202);
    await expect.poll(() => agent.results.length, { timeout: 20000 }).toBe(n + 1);
    await expect.poll(() => agent.results[n].length, { timeout: 20000 }).toBeGreaterThan(0);
    return agent.results[n];
  };

  beforeAll(async () => {
    dir = await freshDir("caption-custom-editor");
    const file = await makeSample(dir, { long: false });
    // Own settings: "my default" saved here must not reach other test files.
    const settings = await new UserSettings(path.join(dir, "user", "settings.json")).load();
    srv = await startServer({ projectFile: file, port: 0, log: false, settings, agentQuery: agent.query });
    browser = await chromium.launch({ args: ["--enable-blink-features=CanvasDrawElement"] });
    page = await browser.newPage({ viewport: { width: 1500, height: 900 } });
    page.on("pageerror", (e) => errors.push(e.message));
    await page.addInitScript(() => localStorage.setItem("chrisCut.chatOpen", "0"));
    await page.goto(srv.url);
    await page.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 90_000 });
    await page.evaluate(async (style) => {
      const p = structuredClone(window.chrisCut.store.project);
      p.subtitles.style = { ...p.subtitles.style, ...style };
      p.subtitles.items = [{ start: 2.6, end: 4, text: "Universidade Federal", words: [{ text: "Universidade", start: 2.6, end: 3.4 }, { text: "Federal", start: 3.4, end: 4 }] }];
      window.chrisCut.store.apply(p);
      await window.chrisCut.store.flush();
    }, defaultCaptionStyle(1080, 1920));
  });

  afterAll(async () => {
    await browser?.close();
    await srv?.close();
  });

  it("the tool refuses forbidden code (nothing changes) and creates and applies a valid one", async () => {
    agent.script.push([{ tools: [{ name: "set_caption_animation", input: { name: "Spy", code: "function draw(w){ fetch('/api/settings'); return {}; }" } }] }, { text: "no" }]);
    const bad = await chat("neon please");
    const r0 = bad[0].result as { isError?: boolean; content: { text: string }[] };
    expect(r0.isError).toBe(true);
    expect(r0.content[0].text).toContain(t("captionCustom.forbidden", { word: "fetch" }));
    expect((await snap()).project.subtitles.style.animation).toBe("palavra");

    agent.script.push([
      { tools: [{ name: "set_caption_animation", input: { name: "Pink lift", code: LIFT, colors: { mark: { label: "Mark", value: "#FF2BD6" } }, style: { fontSize: 80 } } }] },
      { text: "Done." },
    ]);
    const ok = await chat("the spoken word on a pink box, lifted");
    expect((ok[0].result as { isError?: boolean }).isError).toBeFalsy();
    const s = await snap();
    expect(s.project.subtitles.style).toMatchObject({ animation: "custom", fontSize: 80, custom: { name: "Pink lift", path: "animations/captions/pink-lift.js", colors: { mark: { value: "#FF2BD6" } } } });
    expect(s.captionAnimation).toEqual({ path: "animations/captions/pink-lift.js", code: LIFT });
    expect(await readFile(path.join(dir, "animations", "captions", "pink-lift.js"), "utf8")).toBe(LIFT);
  });

  it("the export and the preview show the same frame", async () => {
    const lp = await loadProject(path.join(dir, "Exemplo.chris"));
    const still = path.join(dir, "out", "custom-still.png");
    await render(lp, { still: true, range: { start: 3.75, end: 4 }, output: still, probeCache: new ProbeCache() });
    const rs = await region(still, 0, 900, 1080, 500);
    const bs = pinkBox(rs, 1080);
    // The export ran the code: "Federal" is on a pink box.
    expect(bs.n).toBeGreaterThan(2000);

    await page.evaluate(() => window.chrisCut.seek(3.75));
    await page.waitForSelector(".subtitle-layer.ghost iframe.captions-frame", { state: "attached" });
    await page.waitForFunction(() => document.fonts.check('800 80px "Work Sans"'));
    let shot = await page.locator("#preview").screenshot();
    for (let i = 0; i < 20; i++) {
      await page.waitForTimeout(150);
      const cur = await page.locator("#preview").screenshot();
      if (cur.equals(shot)) break;
      shot = cur;
    }
    const png = path.join(dir, "out", "custom-preview.png");
    await writeFile(png, shot);
    const rp = await region(png, 0, 900, 1080, 500, "scale=1080:1920:flags=bicubic,");
    const bp = pinkBox(rp, 1080);
    expect(bp.n).toBeGreaterThan(1000);
    for (const k of ["left", "right", "top", "bottom"] as const) expect(Math.abs(bp[k] - bs[k]), `${k}: preview ${bp[k]} × export ${bs[k]}`).toBeLessThanOrEqual(12);
  });

  it("the inspector: a ✦ entry in the menu and only the basic adjustments (font, size, color, declared colors)", async () => {
    await page.evaluate(() => window.chrisCut.store.select({ kind: "subtitles" }));
    await page.waitForSelector(".insp select.insp-anim");
    expect(await page.locator('.insp select.insp-anim option[value="custom"]').textContent()).toBe(t("captionCustom.label", { name: "Pink lift" }));
    expect(await page.locator(".insp select.insp-anim").inputValue()).toBe("custom");
    expect(await page.locator('.insp [data-prop="caption-size"] .sc-in').count()).toBe(1);
    for (const sel of ['[data-prop="caption-toggles"]', '[data-prop="caption-box"]', ".cs-lines", '[data-param="highlightColor"]']) expect(await page.locator(`.insp ${sel}`).count(), sel).toBe(0);
    const well = page.locator('.insp [data-custom-color="mark"]');
    expect(await well.inputValue()).toBe("#ff2bd6");
    await well.evaluate((el: HTMLInputElement) => {
      el.value = "#00ff00";
      el.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await expect.poll(() => page.evaluate(() => window.chrisCut.store.project.subtitles.style.custom?.colors?.mark.value)).toBe("#00FF00");
    // Another animation keeps the ✦ entry to come back to.
    await page.selectOption(".insp select.insp-anim", "cor");
    await expect.poll(() => page.evaluate(() => window.chrisCut.store.project.subtitles.style.animation)).toBe("cor");
    expect(await page.locator('.insp select.insp-anim option[value="custom"]').count()).toBe(1);
    // Saved like that: the ✦ animation's code stays with the page, or coming back to it would show (and save) nothing.
    await expect.poll(async () => (await snap()).project.subtitles.style.animation).toBe("cor");
    await expect.poll(() => page.evaluate(() => window.chrisCut.store.saveState)).toBe("saved");
    expect(await page.evaluate(() => (window.chrisCut.store as unknown as { snapshot: { captionAnimation?: { code?: string } } }).snapshot.captionAnimation?.code)).toBe(LIFT);
    expect(await page.locator(".insp .cs-lines").count()).toBe(1);
    await page.selectOption(".insp select.insp-anim", "custom");
    await expect.poll(() => page.evaluate(() => window.chrisCut.store.project.subtitles.style.animation)).toBe("custom");
  });

  it("💬 asks the assistant for an adjustment; '+ ask the AI' for a new one (the chat opens with a prompt to complete)", async () => {
    await page.waitForSelector(".insp .cs-ask-adjust");
    await page.click(".insp .cs-ask-adjust");
    await expect.poll(() => page.locator(".chat textarea").inputValue()).toBe(t("captionCustom.askAdjustPrompt", { name: "Pink lift" }));
    expect(await page.evaluate(() => document.activeElement?.matches(".chat textarea"))).toBe(true);
    await page.selectOption(".insp select.insp-anim", "__ask");
    await expect.poll(() => page.locator(".chat textarea").inputValue()).toBe(t("captionCustom.askNewPrompt"));
    expect(await page.locator(".insp select.insp-anim").inputValue()).toBe("custom");
  });

  it("☆ saves it as my default with its code; ↺ writes it back into the project", async () => {
    await page.click(".insp .cs-save-default");
    await expect
      .poll(async () => ((await (await fetch(srv.url + "/api/settings")).json()) as SettingsView).captionStyle?.custom?.code)
      .toBe(LIFT);
    const settings = (await (await fetch(srv.url + "/api/settings")).json()) as SettingsView;
    expect(settings.captionStyle).toMatchObject({ style: { animation: "custom" }, custom: { name: "Pink lift", colors: { mark: { value: "#00FF00" } } } });
    // A default with forbidden code is refused.
    const bad = await fetch(srv.url + "/api/settings", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ captionStyle: { ...settings.captionStyle, custom: { name: "x", code: "function draw(w){ return window; }" } } }),
    });
    expect(bad.status).toBe(400);
    await page.selectOption(".insp select.insp-anim", "karaoke");
    await expect.poll(() => page.evaluate(() => window.chrisCut.store.project.subtitles.style.animation)).toBe("karaoke");
    await page.click(".insp .cs-use-default");
    await expect.poll(() => page.evaluate(() => window.chrisCut.store.project.subtitles.style.animation)).toBe("custom");
    await expect.poll(async () => (await snap()).project.subtitles.style.animation).toBe("custom");
    expect((await snap()).project.subtitles.style.custom).toMatchObject({ name: "Pink lift", path: "animations/captions/pink-lift.js" });
    expect((await snap()).captionAnimation?.code).toBe(LIFT);
  });

  it("Text mode's caption style panel (S3, E2; no caption bar over the preview): the ✦ entry, size, the declared colors, 💬", async () => {
    await openTextMode(page);
    expect(await page.locator("#textMode #captionBar").isVisible()).toBe(false);
    await page.evaluate(() => window.chrisCut.textMode.go("captions", { alone: true, back: "captions" }));
    const panel = page.locator('#textMode [data-panel="caption-style"]');
    const anim = panel.locator('[data-sec="animation"]');
    await anim.waitFor();
    expect(await anim.locator(".csp-head").textContent()).toContain(t("captionStyle.animation"));
    // The ✦ card names the project's animation and is the one in use.
    const ai = anim.locator('.cs-anim-card.ai[data-anim="custom"]');
    expect(await ai.count()).toBe(1);
    expect(await ai.textContent()).toContain(t("captionCustom.label", { name: "Pink lift" }));
    expect(await ai.getAttribute("aria-pressed")).toBe("true");
    expect(await panel.locator(".cs-size").count()).toBe(1);
    expect(await anim.locator(".cs-ask-adjust").count()).toBe(1);
    // Its declared colors right in the panel.
    expect(await anim.locator('[data-custom-color="mark"]').count()).toBe(1);
    // A built-in animation hides the custom one's controls; the ✦ card stays among the cards.
    await anim.locator('.cs-anim-card[data-anim="cor"]').click();
    await expect.poll(() => page.evaluate(() => window.chrisCut.store.project.subtitles.style.animation)).toBe("cor");
    await expect.poll(() => anim.locator('[data-custom-color="mark"]').count()).toBe(0);
    expect(await anim.locator(".cs-ask-adjust").count()).toBe(0);
    expect(await anim.locator('.cs-anim-card.ai[data-anim="custom"]').count()).toBe(1);
    await anim.locator('.cs-anim-card[data-anim="custom"]').click();
    await expect.poll(() => page.evaluate(() => window.chrisCut.store.project.subtitles.style.animation)).toBe("custom");
    await expect.poll(() => anim.locator('[data-custom-color="mark"]').count()).toBe(1);
  });

  it("no errors in the page", () => {
    expect(errors).toEqual([]);
  });
});
