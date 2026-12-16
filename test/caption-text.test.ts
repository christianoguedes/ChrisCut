/**
 * Caption text and looks: words of an edited subtitle keep their timings
 * (and a line break starts a new phrase), the line modes are exact on screen
 * (a wide font never makes "one line" take two, nor "two lines" take three),
 * capitals and shadow (animated CSS and the static ASS), the ready-made looks,
 * and the inspector (look chips, text toggles, box, Enter in the text box).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import path from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { makeSample } from "../examples/make-sample.js";
import { CAPTION_LOOKS, captionLookStyle, currentCaptionLook } from "../src/core/caption-looks.js";
import { alignWords, CAPTION_RUNTIME, captionShowTime, captionBlocksHtml, captionCss, captionGroups, captionRuntimeData, defaultCaptionStyle, itemWords } from "../src/core/captions.js";
import { setLocale, t } from "../src/i18n/index.js";
import { buildAss } from "../src/render/ass.js";
import { parseProject, type Project } from "../src/schema/project.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import { freshDir } from "./helpers.js";

const timed = (text: string, from = 0, step = 0.3) => text.split(" ").map((w, i) => ({ text: w, start: from + i * step, end: from + i * step + step - 0.02 }));
const project = (style: Record<string, unknown> = {}, text = "Universidade Federal de Catalão", words = timed(text)): Project =>
  parseProject({ format: { aspect: "9:16" }, subtitles: { style: { ...defaultCaptionStyle(1080, 1920), ...style }, items: [{ start: 0, end: 4, text, words }] } });
const phrases = (p: Project) => captionGroups(p).map((g) => g.words.map((w) => w.text).join(" "));

describe("the moment a caption shows whole (a click on it in the Captions tab seeks there)", () => {
  it("a word-by-word caption: after its first phrase's last word came in, never past the phrase", () => {
    const p = project();
    const g = captionGroups(p)[0];
    const at = captionShowTime(p, 0)!;
    expect(at).toBeGreaterThan(g.words[g.words.length - 1].start);
    expect(at).toBeLessThan(g.end);
  });

  it("a caption without word timings: a little after it starts; no caption: null", () => {
    const p = parseProject({ format: { aspect: "9:16" }, subtitles: { items: [{ start: 2, end: 4, text: "Olá" }] } });
    expect(captionShowTime(p, 0)).toBeCloseTo(2.3);
    expect(captionShowTime(p, 5)).toBeNull();
  });
});

describe("an edited subtitle keeps its word timings", () => {
  const own = timed("hoje eu vou mostrar o editor");

  it("same number of words: the new words take the old timings, one to one", () => {
    const out = alignWords(own, "hoje eu vou mostrar o ChrisCut");
    expect(out.map((w) => w.text)).toEqual(["hoje", "eu", "vou", "mostrar", "o", "ChrisCut"]);
    expect(out.map((w) => w.start)).toEqual(own.map((w) => w.start));
  });

  it("words added, removed or replaced: the matching words keep their time, the others share it, in order", () => {
    const added = alignWords(own, "hoje eu vou mostrar o novo editor");
    expect(added.map((w) => w.text)).toEqual(["hoje", "eu", "vou", "mostrar", "o", "novo", "editor"]);
    expect(added[6]).toMatchObject({ start: own[5].start, end: own[5].end });
    const removed = alignWords(own, "hoje vou mostrar o editor");
    expect(removed.map((w) => w.start)).toEqual([own[0].start, own[2].start, own[3].start, own[4].start, own[5].start]);
    const replaced = alignWords(own, "hoje nós dois vamos mostrar o editor");
    expect(replaced.map((w) => w.text)).toEqual(["hoje", "nós", "dois", "vamos", "mostrar", "o", "editor"]);
    expect(replaced[1].start).toBeCloseTo(own[1].start, 6);
    expect(replaced[3].end).toBeCloseTo(own[2].end, 6);
    for (const list of [added, removed, replaced]) for (let i = 1; i < list.length; i++) expect(list[i].start).toBeGreaterThanOrEqual(list[i - 1].end - 1e-9);
  });

  it("the animated captions show the edited text", () => {
    const p = project({ wordsPerGroup: 12, fontSize: 40 }, "hoje eu vou mostrar o novo editor", own);
    expect(phrases(p)).toEqual(["hoje eu vou mostrar o novo editor"]);
  });

  it("a line break starts a new phrase (animated) and stays a line break (static)", () => {
    const p = project({ wordsPerGroup: 12, fontSize: 40 }, "hoje eu vou\nmostrar o editor", own);
    expect(phrases(p)).toEqual(["hoje eu vou", "mostrar o editor"]);
    const untimed = itemWords({ start: 0, end: 2, text: "um dois\ntrês" });
    expect(untimed.words.map((w) => !!w.br)).toEqual([false, false, true]);
    const ass = buildAss(project({ animation: "none" }, "um dois\ntrês", []), 1080, 1920);
    expect(ass).toContain("um dois\\Ntrês");
  });
});

describe("capitals and shadow", () => {
  it("animated: text-transform in the CSS; shadow on by default, off when asked or with a box", () => {
    expect(captionCss(project({ uppercase: true }))).toContain("text-transform:uppercase");
    expect(captionCss(project())).not.toContain("text-transform");
    expect(captionCss(project())).toMatch(/text-shadow:0 6px 18px/);
    expect(captionCss(project({ shadow: false }))).toContain("text-shadow:none");
    expect(captionCss(project({ backgroundColor: "#000000" }))).toContain("text-shadow:none");
  });

  it("capitals take more room: phrases are re-split", () => {
    const text = "Universidade Federal de Catalão abre inscrições para o vestibular deste ano";
    expect(phrases(project({ uppercase: true, wordsPerGroup: 12 }, text)).length).toBeGreaterThan(phrases(project({ wordsPerGroup: 12 }, text)).length);
  });

  it("static (ASS): capital letters in the text; a shadow only when asked, straight down", () => {
    const style = (p: Project) => buildAss(p, 1080, 1920).split("\n").find((l) => l.startsWith("Style:"))!.split(",");
    const plain = project({ animation: "none", fontSize: 100 }, "Olá, você");
    expect(style(plain)[17]).toBe("0");
    expect(buildAss(plain, 1080, 1920)).not.toContain("\\yshad");
    const shadow = project({ animation: "none", fontSize: 100, shadow: true, uppercase: true }, "Olá, você");
    expect(style(shadow)[17]).toBe("6");
    const ass = buildAss(shadow, 1080, 1920);
    expect(ass).toContain("\\xshad0\\yshad6}OLÁ, VOCÊ");
    // With a box there is no shadow.
    expect(style(project({ animation: "none", shadow: true, backgroundColor: "#000000" }))[17]).toBe("0");
  });
});

describe("shadow color", () => {
  it("animated: the CSS shadow takes shadowColor (black when unset)", () => {
    expect(captionCss(project())).toMatch(/text-shadow:0 6px 18px rgba\(0,0,0,0\.45\)/);
    expect(captionCss(project({ shadowColor: "#FF0000" }))).toMatch(/text-shadow:0 6px 18px rgba\(255,0,0,0\.45\)/);
    // No shadow: the color changes nothing.
    expect(captionCss(project({ shadow: false, shadowColor: "#FF0000" }))).toContain("text-shadow:none");
  });

  it("static (ASS): the back colour is the shadow color, half transparent; a box keeps its own", () => {
    const style = (p: Project) => buildAss(p, 1080, 1920).split("\n").find((l) => l.startsWith("Style:"))!.split(",");
    expect(style(project({ animation: "none", shadow: true }))[6]).toBe("&H80000000");
    // #FF8800 → &H AA BB GG RR
    expect(style(project({ animation: "none", shadow: true, shadowColor: "#FF8800" }))[6]).toBe("&H800088FF");
    expect(style(project({ animation: "none", shadow: true, shadowColor: "#FF8800", backgroundColor: "#102030", backgroundOpacity: 1 }))[6]).toBe("&H00302010");
  });
});

describe("ready-made looks", () => {
  it("each look has a name in every language and sets the look, not the placement nor the font", () => {
    for (const l of CAPTION_LOOKS) {
      expect(l.label).toBe(t(`captionStyle.look_${l.id}` as Parameters<typeof t>[0]));
      expect(l.label).not.toMatch(/^captionStyle\./);
    }
    setLocale("pt-BR");
    expect(CAPTION_LOOKS.find((l) => l.id === "jornal")!.label).toContain("Tarja de jornal");
    setLocale("en-US");
    const st = captionLookStyle("jornal", 1080, 1920);
    expect(st).toMatchObject({ uppercase: true, backgroundColor: "#101418", animation: "cor", lines: "two" });
    for (const k of ["x", "y", "maxWidth", "align", "fontFamily"]) expect(st).not.toHaveProperty(k);
    // A look without a box removes it; sizes follow the frame.
    expect(captionLookStyle("limpa", 1080, 1920)).toHaveProperty("backgroundColor", undefined);
    expect(captionLookStyle("pop", 1280, 720).fontSize).toBeCloseTo((112 * 720) / 1080, 0);
  });

  it("the look a style is in is recognised", () => {
    for (const l of CAPTION_LOOKS) {
      const p = project(captionLookStyle(l.id, 1080, 1920));
      expect(currentCaptionLook(p.subtitles.style)).toBe(l.id);
    }
    expect(currentCaptionLook(project({ color: "#123456" }).subtitles.style)).toBeUndefined();
  });
});

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch({ args: ["--enable-blink-features=CanvasDrawElement"] });
});
afterAll(async () => {
  await browser?.close();
});

describe("line modes are exact on screen", () => {
  /** Lines and width of every phrase drawn by the export's animation code (each at the middle of its words). */
  async function drawn(page: Page, p: Project): Promise<{ text: string; lines: number; width: number }[]> {
    const groups = captionGroups(p);
    const html = `<style>body{margin:0;width:1080px;height:1920px;position:relative}${captionCss(p)}</style>${captionBlocksHtml(p, groups, [])}`;
    await page.setContent(html);
    const times = groups.map((g) => (g.words[0].start + g.words[g.words.length - 1].end) / 2);
    return page.evaluate(
      ({ code, data, times }) => {
        const draw = (new Function(`${code}\nreturn chrisCaptions;`)() as (d: Document, x: unknown) => (t: number) => void)(document, data);
        return times.map((tt, i) => {
          draw(tt);
          const g = document.getElementById(`g${i}`)!;
          const ws = [...g.querySelectorAll<HTMLElement>(".w")];
          const line = g.querySelector<HTMLElement>(".line")!.getBoundingClientRect();
          return { text: g.textContent ?? "", lines: new Set(ws.map((w) => w.offsetTop)).size, width: line.width };
        });
      },
      { code: CAPTION_RUNTIME, data: captionRuntimeData(p, groups), times },
    );
  }

  // Wide capitals in a wide font: far wider than the per-character estimate the phrases are split by.
  const WIDE = "WOMBAT MAMMOTH WALRUS MOOSE WOMBAT MAMMOTH WALRUS MOOSE WOMBAT MAMMOTH WALRUS MOOSE";
  const wide = (style: Record<string, unknown>) => project({ fontFamily: "DejaVu Sans", fontSize: 90, wordsPerGroup: 12, maxWidth: 900, outlineWidth: 0, ...style }, WIDE);

  it("'one line' never wraps: a phrase too wide for the box is scaled down into it", async () => {
    const page = await browser.newPage();
    const out = await drawn(page, wide({ lines: "one" }));
    expect(out.length).toBeGreaterThan(1);
    for (const g of out) {
      expect(g.lines).toBe(1);
      expect(g.width).toBeLessThanOrEqual(901);
    }
    await page.close();
  });

  it("'two lines' never takes three", async () => {
    const page = await browser.newPage();
    const out = await drawn(page, wide({ lines: "two" }));
    for (const g of out) {
      expect(g.lines).toBeLessThanOrEqual(2);
      expect(g.width).toBeLessThanOrEqual(901);
    }
    // A long single word in "only the word" mode fits too.
    const word = await drawn(page, project({ fontFamily: "DejaVu Sans", fontSize: 120, lines: "word", maxWidth: 600 }, "Inconstitucionalissimamente"));
    expect(word[0].lines).toBe(1);
    expect(word[0].width).toBeLessThanOrEqual(601);
    await page.close();
  });

  it("phrases that fit are left alone", async () => {
    const page = await browser.newPage();
    const p = project({ lines: "one", wordsPerGroup: 3 }, "Olá a todos");
    await drawn(page, p);
    expect(await page.evaluate(() => document.getElementById("g0")!.style.transform)).toBe("");
    await page.close();
  });
});

describe("subtitles inspector: looks, text toggles, box and the text box", () => {
  let srv: RunningServer;
  let page: Page;
  const errors: string[] = [];
  beforeAll(async () => {
    const dir = await freshDir("caption-text");
    const file = await makeSample(path.join(dir, "proj"), { long: false });
    srv = await startServer({ projectFile: file, port: 0, log: false });
    page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
    page.on("pageerror", (e) => errors.push(e.message));
    await page.addInitScript(() => localStorage.setItem("chrisCut.chatOpen", "0"));
    await page.goto(srv.url);
    await page.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 90_000 });
    await page.evaluate(() => window.chrisCut.store.select({ kind: "subtitles" }));
    await page.waitForSelector(".insp .cs-looks .cs-look");
  });
  afterAll(async () => {
    await srv?.close();
  });
  const style = () => page.evaluate(() => window.chrisCut.store.project.subtitles.style);
  /** Types a value in a scrub field (again if the panel was redrawn under the typing) until `read` gives `want`. */
  const typeValue = (sel: string, value: string, read: () => Promise<unknown>, want: unknown) =>
    expect
      .poll(async () => {
        await page.locator(sel).waitFor();
        const el = page.locator(sel);
        await el.click();
        await el.fill(value);
        await el.press("Enter");
        return read();
      }, { timeout: 15000, interval: 300 })
      .toEqual(want);

  it("a look chip applies the look (keeping the position and the font) and shows as chosen; it has a name as tooltip", async () => {
    const before = await style();
    const chip = page.locator('.insp .cs-look[data-look="jornal"]');
    expect(await chip.getAttribute("data-tip")).toBe(t("captionStyle.look_jornal"));
    await chip.click();
    await expect.poll(async () => (await style()).uppercase).toBe(true);
    const after = await style();
    expect(after).toMatchObject({ animation: "cor", backgroundColor: "#101418", y: before.y, fontFamily: before.fontFamily });
    await expect.poll(() => page.locator(".insp .cs-look.on").getAttribute("data-look")).toBe("jornal");
    // Another look takes the box away.
    await page.click('.insp .cs-look[data-look="karaoke"]');
    await expect.poll(async () => (await style()).animation).toBe("karaoke");
    expect((await style()).backgroundColor).toBeUndefined();
    expect((await style()).uppercase).toBe(false);
  });

  it("bold, italic, capitals and shadow are icon toggles with tooltips", async () => {
    const tog = (k: string) => page.locator(`.insp .cs-toggles [data-toggle="${k}"]`);
    expect(await tog("uppercase").getAttribute("data-tip")).toBe(t("captionStyle.uppercase"));
    await tog("uppercase").click();
    await expect.poll(async () => (await style()).uppercase).toBe(true);
    await expect.poll(async () => (await tog("uppercase").getAttribute("class")) ?? "").toContain("on");
    await tog("shadow").click();
    await expect.poll(async () => (await style()).shadow).toBe(false);
    await tog("italic").click();
    await expect.poll(async () => (await style()).italic).toBe(true);
  });

  it("box: on, color and opacity dragged in % in one row; the outline thickness sits next to its color", async () => {
    await page.click('.insp [data-prop="caption-box"] input[type=checkbox]');
    await expect.poll(async () => (await style()).backgroundColor).toBe("#000000");
    await typeValue('.insp [data-prop="caption-box"] .sc-in', "80", async () => Math.round((await style()).backgroundOpacity * 100), 80);
    // The shadow is not drawn with a box: its toggle is off.
    expect(await page.locator('.insp .cs-toggles [data-toggle="shadow"]').isDisabled()).toBe(true);
    await typeValue(".insp .cs-outline-w .sc-in", "7", async () => (await style()).outlineWidth, 7);
  });

  it("the text box: Enter keeps the text, Shift+Enter breaks the line, Esc undoes", async () => {
    await page.evaluate(() => window.chrisCut.store.select({ kind: "subtitle", index: 0 }));
    const ta = page.locator(".insp textarea.sub-text");
    await ta.click();
    await ta.press("End");
    await ta.press("Shift+Enter");
    await ta.type("linha dois");
    await ta.press("Enter");
    await expect.poll(() => page.evaluate(() => window.chrisCut.store.project.subtitles.items[0].text)).toMatch(/\nlinha dois$/);
    expect(await page.evaluate(() => document.activeElement?.tagName)).not.toBe("TEXTAREA");
    const kept = await page.evaluate(() => window.chrisCut.store.project.subtitles.items[0].text);
    await ta.click();
    await ta.type(" descartado");
    await ta.press("Escape");
    await expect.poll(() => page.evaluate(() => window.chrisCut.store.project.subtitles.items[0].text)).toBe(kept);
  });

  it("an edit elsewhere leaves the captions alone; a new color restyles them in place (no new composition)", async () => {
    // Animated captions with word timings, the composition loaded.
    await page.evaluate(() => {
      const s = window.chrisCut.store;
      const p = structuredClone(s.project);
      p.subtitles.style.animation = "palavra";
      p.subtitles.style.backgroundColor = undefined;
      p.subtitles.items = p.subtitles.items.map((it) => {
        const ws = it.text.split(/\s+/).filter(Boolean);
        const d = (it.end - it.start) / ws.length;
        return { ...it, text: ws.join(" "), words: ws.map((w, i) => ({ text: w, start: it.start + i * d, end: it.start + (i + 1) * d - 0.01 })) };
      });
      s.apply(p);
    });
    await page.evaluate(() => window.chrisCut.seek(0.6));
    const frame = page.locator(".subtitle-layer.ghost iframe.captions-frame");
    await frame.waitFor({ state: "attached", timeout: 20000 });
    await frame.evaluate((f) => ((f as HTMLIFrameElement).dataset.mark = "1"));
    type Stats = { builds: number; restyles: number };
    const stats = () => page.evaluate(() => ({ ...(window.chrisCut.engine as unknown as { subs: { stats: Stats } }).subs.stats }));
    const s0 = await stats();
    // Renaming a clip: nothing to rebuild.
    await page.evaluate(() => {
      const s = window.chrisCut.store;
      const p = structuredClone(s.project);
      p.clips[0].name = "renamed";
      s.apply(p);
    });
    expect(await stats()).toEqual(s0);
    // A new highlight color: the same composition, restyled.
    await page.evaluate(() => {
      const s = window.chrisCut.store;
      const p = structuredClone(s.project);
      p.subtitles.style.highlightColor = "#00FF00";
      p.subtitles.style.outlineColor = "#FF0000";
      s.apply(p);
    });
    const s1 = await stats();
    expect(s1).toEqual({ builds: s0.builds, restyles: s0.restyles + 1 });
    expect(await page.locator(".subtitle-layer iframe.captions-frame").count()).toBe(1);
    expect(await page.locator(".subtitle-layer iframe.captions-frame").getAttribute("data-mark")).toBe("1");
    const inFrame = await page.locator(".subtitle-layer iframe.captions-frame").evaluate((f) => {
      const d = (f as HTMLIFrameElement).contentDocument!;
      return d.getElementById("cc")!.textContent ?? "";
    });
    expect(inFrame).toContain("#FF0000");
    const data = await page.locator(".subtitle-layer iframe.captions-frame").evaluate((f) => ((f as HTMLIFrameElement).contentWindow as unknown as { __chrisCaptionData: { hl: string } }).__chrisCaptionData.hl);
    expect(data).toBe("#00FF00");
    // A new size re-splits the phrases: a rebuild.
    await page.evaluate(() => {
      const s = window.chrisCut.store;
      const p = structuredClone(s.project);
      p.subtitles.style.fontSize += 20;
      s.apply(p);
    });
    expect((await stats()).builds).toBe(s0.builds + 1);
  });

  it("no errors in the page", () => {
    expect(errors).toEqual([]);
  });
});
