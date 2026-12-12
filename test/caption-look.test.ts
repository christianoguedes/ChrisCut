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
  CAPTION_RUNTIME,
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
    await page.waitForFunction(() => window.chrisCut?.state().clips > 0);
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
