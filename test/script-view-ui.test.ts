/**
 * ScriptView (docs/TEXT-JOURNEY.md, 6.5; web/src/ui/script-view.ts) in a real Chrome:
 * file headers and paragraph times, the six mark looks, word clicks, mark clicks and
 * drag ranges on word boundaries (I-beam cursor), the played word, repainting only what
 * changed, and 10 000 words that open fast and scroll (lazy paragraphs). The component is
 * bundled on its own (esbuild) with the app's styles.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright";
import type { ScriptBlock, ScriptDoc, ScriptToken } from "../src/core/script.js";
import { importEsbuild } from "../src/core/unpacked.js";
import { t } from "../src/i18n/index.js";
import { freshDir } from "./helpers.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

type SV = typeof import("../web/src/ui/script-view.js");
type View = InstanceType<SV["ScriptView"]>;
declare global {
  interface Window {
    SV: SV;
    view: View;
    svlog: unknown[];
    svDoc: ScriptDoc;
  }
}

/** A doc: one block per file run; `|` in the text is a pause of 1.8 s; times 0.4 s a word. */
function makeDoc(files: { asset: string; clip: string; text: string; start: number }[]): ScriptDoc {
  const blocks: ScriptBlock[] = files.map((f) => {
    const tokens: ScriptToken[] = [];
    let at = f.start;
    let id = 0;
    for (const w of f.text.split(/\s+/).filter(Boolean)) {
      if (w === "|") {
        tokens.push({ key: `${f.clip}:p${id}`, kind: "pause", text: "1.8", assetId: f.asset, clipId: f.clip, cut: false, srcStart: at, srcEnd: at + 1.8, start: at, end: at + 1.8 });
        at += 1.8;
        continue;
      }
      tokens.push({ key: `${f.clip}:${id}`, kind: "word", text: w, wordId: id, assetId: f.asset, clipId: f.clip, cut: false, srcStart: at, srcEnd: at + 0.4, start: at, end: at + 0.4 });
      id++;
      at += 0.4;
    }
    return { assetId: f.asset, clipIds: [f.clip], tokens, start: f.start };
  });
  return { blocks, tokens: blocks.flatMap((b) => b.tokens), untranscribed: [] };
}

const DOC = makeDoc([
  { asset: "take1", clip: "c1", start: 0, text: "Olá pessoal, é… hoje vamos falar de edição. | E é muito mais fácil do que parece, né." },
  { asset: "take2", clip: "c2", start: 14, text: "A primeira coisa é, é escolher… A primeira coisa é escolher o que fica. E o que, o que o que sai." },
  { asset: "take2", clip: "c3", start: 31, text: "Depois vem a ordem. tipo você conta a história como quiser." },
]);
const key = (clip: string, i: number) => `${clip}:${i}`;

let browser: Browser;
let page: Page;
let js = "";
let css = "";

beforeAll(async () => {
  const dir = await freshDir("script-view-ui");
  const entry = path.join(dir, "entry.ts");
  await writeFile(entry, `import * as sv from ${JSON.stringify(path.join(ROOT, "web/src/ui/script-view.ts"))};\n(window as any).SV = sv;\n`);
  const esbuild = await importEsbuild();
  const out = await esbuild.build({ entryPoints: [entry], bundle: true, write: false, format: "iife", platform: "browser", target: "es2022", logLevel: "silent" });
  js = out.outputFiles[0].text;
  css = (await Promise.all(["web/src/style.css", "web/src/styles/script-view.css"].map((f) => readFile(path.join(ROOT, f), "utf8")))).join("\n");
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
});

beforeEach(async () => {
  await page?.close();
  page = await browser.newPage({ viewport: { width: 1100, height: 900 } });
  await page.setContent(
    `<!doctype html><html><head><style>${css} body{overflow:hidden}</style></head><body>` +
      `<div id="scroller" style="position:absolute;left:0;top:0;width:760px;height:700px;overflow:auto;padding:24px;box-sizing:border-box"><div id="host"></div></div>` +
      `</body></html>`,
  );
  await page.addScriptTag({ content: js });
  await page.evaluate(() => (window.svlog = []));
});

/** Builds the view with `doc` and options; callbacks push to window.svlog. */
async function mount(doc: ScriptDoc, opts: { marks?: [string, { look: string; color?: string; id?: string }][]; times?: boolean; fileHeaders?: boolean; range?: boolean } = {}): Promise<void> {
  await page.evaluate(
    ({ doc, opts }) => {
      window.svDoc = doc;
      window.view = new window.SV.ScriptView(document.querySelector("#host")!, {
        doc,
        marks: opts.marks ? new Map(opts.marks as never) : undefined,
        times: opts.times,
        fileHeaders: opts.fileHeaders,
        asset: (id) => ({ name: `${id}.mp4`, type: "video" }),
        onWord: (k) => window.svlog.push(["word", k]),
        onMark: (id, anchor) => window.svlog.push(["mark", id, anchor.className]),
        onRange: opts.range === false ? undefined : (keys) => window.svlog.push(["range", keys]),
      });
    },
    { doc, opts },
  );
}
const log = () => page.evaluate(() => window.svlog.splice(0));
/** A computed colour, `rgba(…)` or `color(srgb …)` (what color-mix() gives), as [r, g, b, a] in 0..255 and 0..1. */
function rgba(c: string): number[] {
  const n = (c.match(/[\d.]+/g) ?? []).map(Number);
  if (c.startsWith("color(")) return [...n.slice(0, 3).map((x) => Math.round(x * 255)), n[3] ?? 1];
  return [n[0], n[1], n[2], n[3] ?? 1];
}
const w = (k: string) => page.locator(`.sv-w[data-k="${k}"]`);
const style = (k: string, prop: string) => w(k).evaluate((el, p) => getComputedStyle(el.closest(".sv-mark") ?? el).getPropertyValue(p), prop);

describe("ScriptView", () => {
  it("the file name above its first paragraph, the time of each paragraph on the left, pauses as pills", async () => {
    await mount(DOC);
    const files = page.locator(".sv-file");
    expect(await files.allInnerTexts()).toEqual(["take1.mp4", "take2.mp4"]);
    expect(await page.locator(".sv-file svg").count()).toBe(2);
    expect(await page.locator(".sv-time").allInnerTexts()).toEqual(["0:00", "0:14", "0:31"]);
    expect(await page.locator(".sv-para").count()).toBe(3);
    // The time sits left of its paragraph's text, on the same row.
    const [time, text] = await Promise.all([page.locator(".sv-time").first().boundingBox(), page.locator(".sv-text").first().boundingBox()]);
    expect(time!.x + time!.width).toBeLessThan(text!.x);
    expect(Math.abs(time!.y - text!.y)).toBeLessThan(10);
    const pill = page.locator(".sv-w.sv-pause");
    expect(await pill.count()).toBe(1);
    expect(await pill.innerText()).toBe("1.8 s");
    expect(await pill.locator("svg").count()).toBe(1);
    expect(await pill.getAttribute("data-tip")).toBe(t("scriptView.pauseTip"));
    // I-beam over the text; read only.
    expect(await page.locator(".sv-text").first().evaluate((e) => getComputedStyle(e).cursor)).toBe("text");
    expect(await page.locator("[contenteditable]").count()).toBe(0);
    expect(await page.locator(".sv").getAttribute("aria-label")).toBe(t("scriptView.label"));

    await page.evaluate(() => window.view.update({ times: false, fileHeaders: false }));
    expect(await page.locator(".sv-time").count()).toBe(0);
    expect(await page.locator(".sv-file").count()).toBe(0);
    expect(await page.locator(".sv-w").count()).toBe(DOC.tokens.length);
  });

  it("long runs of one file are split into paragraphs at sentence ends, each with its time", async () => {
    const sentence = "Isto é uma frase de dez palavras para o teste.";
    const doc = makeDoc([{ asset: "long", clip: "L", start: 0, text: Array.from({ length: 12 }, () => sentence).join(" ") }]);
    await mount(doc);
    const times = await page.locator(".sv-time").allInnerTexts();
    // 120 words: paragraphs of 40 words (4 sentences), each 16 s later.
    expect(times).toEqual(["0:00", "0:16", "0:32"]);
    expect(await page.locator(".sv-file").count()).toBe(1);
    const lastWords = await page.locator(".sv-text").evaluateAll((ps) => ps.map((p) => p.querySelector(".sv-w:last-of-type")?.textContent));
    for (const x of lastWords) expect(x).toBe("teste.");
  });

  it("draws the mark looks: struck, dotted, wavy, pick, dim, reading (one element per marked stretch, in the kind's colour)", async () => {
    await mount(DOC, {
      marks: [
        [key("c1", 2), { look: "struck", color: "#f0a23a", id: "f1" }],
        ["c1:p8", { look: "struck", color: "#6ea8ff", id: "p1" }],
        [key("c1", 15), { look: "dotted", color: "#f0a23a", id: "f2" }],
        [key("c2", 0), { look: "wavy", color: "#c58af9", id: "r1" }],
        [key("c2", 1), { look: "wavy", color: "#c58af9", id: "r1" }],
        [key("c2", 2), { look: "wavy", color: "#c58af9", id: "r1" }],
        [key("c2", 3), { look: "wavy", color: "#c58af9", id: "r2" }],
        [key("c3", 0), { look: "pick", id: "pass1" }],
        [key("c3", 1), { look: "pick", id: "pass1" }],
        [key("c3", 4), { look: "dim" }],
        [key("c3", 5), { look: "reading" }],
        [key("c3", 6), { look: "reading" }],
      ],
    });
    // struck: line-through in the kind's colour, light background of it, dimmed text.
    expect(await style(key("c1", 2), "text-decoration-line")).toBe("line-through");
    expect(await style(key("c1", 2), "text-decoration-color")).toBe("rgb(240, 162, 58)");
    expect(rgba(await style(key("c1", 2), "background-color"))).toEqual([240, 162, 58, 0.15]);
    const plain = await w(key("c1", 0)).evaluate((e) => getComputedStyle(e).color);
    expect(await w(key("c1", 2)).evaluate((e) => getComputedStyle(e).color)).not.toBe(plain);
    // a pause pill takes the same look.
    const pp = w("c1:p8");
    expect(await pp.evaluate((e) => getComputedStyle(e).textDecorationLine)).toBe("line-through");
    expect(await pp.evaluate((e) => getComputedStyle(e).borderTopColor)).toBe("rgb(110, 168, 255)");
    // dotted
    expect(await style(key("c1", 15), "text-decoration-style")).toBe("dotted");
    expect(await style(key("c1", 15), "text-decoration-color")).toBe("rgb(240, 162, 58)");
    expect(await style(key("c1", 15), "text-decoration-line")).toBe("underline");
    // wavy: one element for the stretch r1 (three words), another for r2.
    expect(await style(key("c2", 0), "text-decoration-style")).toBe("wavy");
    expect(await style(key("c2", 0), "text-decoration-color")).toBe("rgb(197, 138, 249)");
    const r1 = page.locator('.sv-mark[data-mark="r1"]');
    expect(await r1.count()).toBe(1);
    expect(await r1.locator(".sv-w").count()).toBe(3);
    expect(await page.locator('.sv-mark[data-mark="r2"] .sv-w').count()).toBe(1);
    // pick: green (--audio) background by default.
    expect(rgba(await style(key("c3", 0), "background-color"))).toEqual([63, 143, 107, 0.35]);
    expect(await page.locator('.sv-mark.sv-pick[data-mark="pass1"] .sv-w').count()).toBe(2);
    // dim: muted text; reading: pulses.
    expect(await style(key("c3", 4), "color")).toBe("rgb(139, 146, 156)");
    expect(await style(key("c3", 5), "animation-name")).toBe("sv-pulse");
    expect(await page.locator(".sv-mark.sv-reading .sv-w").count()).toBe(2);
    // Unmarked words have none of it.
    expect(await w(key("c1", 0)).evaluate((e) => e.closest(".sv-mark"))).toBeNull();
    expect(await w(key("c1", 0)).evaluate((e) => getComputedStyle(e).textDecorationLine)).toBe("none");

    // setCurrent: a white outline around that stretch only.
    await page.evaluate(() => window.view.setCurrent("r1"));
    expect(await r1.evaluate((e) => getComputedStyle(e).outlineStyle)).toBe("solid");
    expect(await page.locator(".sv-mark.cur").count()).toBe(1);
    await page.evaluate(() => window.view.setCurrent("f2"));
    expect(await r1.evaluate((e) => e.classList.contains("cur"))).toBe(false);
    expect(await page.locator('.sv-mark.cur[data-mark="f2"]').count()).toBe(1);
    await page.evaluate(() => window.view.setCurrent(null));
    expect(await page.locator(".sv-mark.cur").count()).toBe(0);
  });

  it("reports word clicks, mark clicks (with the stretch as anchor) and drag ranges on word boundaries", async () => {
    await mount(DOC, { marks: [[key("c2", 4), { look: "struck", color: "#c58af9", id: "cut7" }], [key("c2", 5), { look: "struck", color: "#c58af9", id: "cut7" }]] });
    await w(key("c1", 1)).click();
    expect(await log()).toEqual([["word", key("c1", 1)]]);
    await w(key("c2", 5)).click();
    expect(await log()).toEqual([["mark", "cut7", "sv-mark sv-struck"]]);

    // Drag from the middle of a word to the middle of another: every key between, in reading order.
    const a = (await w(key("c1", 4)).boundingBox())!;
    const b = (await w(key("c1", 7)).boundingBox())!;
    await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
    await page.mouse.down();
    await page.mouse.move(a.x + a.width / 2 + 30, a.y + a.height / 2, { steps: 3 });
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 5 });
    // While dragging, the stretch shows selected.
    expect(await page.locator(".sv-w.sel").count()).toBe(4);
    await page.mouse.up();
    expect(await log()).toEqual([["range", [4, 5, 6, 7].map((i) => key("c1", i))]]);
    expect(await page.locator(".sv-w.sel").count()).toBe(0);
    // No text of the page got selected.
    expect(await page.evaluate(() => String(getSelection()))).toBe("");

    // Backwards, starting on a pause: the range still starts and ends on words.
    const p = (await w("c1:p8").boundingBox())!;
    const c = (await w(key("c1", 5)).boundingBox())!;
    await page.mouse.move(p.x + p.width / 2, p.y + p.height / 2);
    await page.mouse.down();
    await page.mouse.move(c.x + c.width / 2, c.y + c.height / 2, { steps: 6 });
    await page.mouse.up();
    expect(await log()).toEqual([["range", [5, 6, 7].map((i) => key("c1", i))]]);

    // Across paragraphs.
    const d = (await w(key("c2", 1)).boundingBox())!;
    await page.mouse.move(b.x + 2, b.y + b.height / 2);
    await page.mouse.down();
    await page.mouse.move(d.x + d.width - 2, d.y + d.height / 2, { steps: 8 });
    await page.mouse.up();
    const got = (await log()) as [string, string[]][];
    expect(got[0][1][0]).toBe(key("c1", 7));
    expect(got[0][1][got[0][1].length - 1]).toBe(key("c2", 1));
    expect(got[0][1]).toContain(key("c2", 0));
  });

  it("without onRange a drag is no range; the click still goes to the word it started on", async () => {
    await mount(DOC, { range: false });
    const a = (await w(key("c1", 0)).boundingBox())!;
    await page.mouse.move(a.x + 3, a.y + a.height / 2);
    await page.mouse.down();
    await page.mouse.up();
    expect(await log()).toEqual([["word", key("c1", 0)]]);
    expect(await page.locator(".sv-w.sel").count()).toBe(0);
    // A drag selects the page's text (to copy it): neither a word click nor a range.
    const b = (await w(key("c1", 4)).boundingBox())!;
    await page.mouse.move(a.x + 3, a.y + a.height / 2);
    await page.mouse.down();
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 5 });
    await page.mouse.up();
    expect(await log()).toEqual([]);
    expect(await page.locator(".sv-w.sel").count()).toBe(0);
  });

  it("highlights the played word", async () => {
    await mount(DOC);
    await page.evaluate(() => window.view.setPlayhead("c1:3"));
    expect(await page.locator(".sv-w.now").count()).toBe(1);
    expect(await w(key("c1", 3)).evaluate((e) => e.classList.contains("now"))).toBe(true);
    // W16 (spec 9.2): the editor's blue, the very colour of the editor's played word (it was --accent before the designer's answer).
    expect(await w(key("c1", 3)).evaluate((e) => getComputedStyle(e).backgroundColor)).toBe("rgb(59, 111, 224)");
    const editor = await page.evaluate(() => {
      const box = document.createElement("div");
      box.className = "script-text";
      box.innerHTML = '<span class="w now">x</span>';
      document.body.append(box);
      const c = getComputedStyle(box.firstElementChild!);
      const out = { bg: c.backgroundColor, fg: c.color };
      box.remove();
      return out;
    });
    expect(await w(key("c1", 3)).evaluate((e) => ({ bg: getComputedStyle(e).backgroundColor, fg: getComputedStyle(e).color }))).toEqual(editor);
    // --accent stays for the cursor and the playhead: not the played word.
    const accent = await page.evaluate(() => {
      const el = document.createElement("i");
      el.style.background = "var(--accent)";
      document.body.append(el);
      const c = getComputedStyle(el).backgroundColor;
      el.remove();
      return c;
    });
    expect(editor.bg).not.toBe(accent);
    await page.evaluate(() => window.view.setPlayhead("c2:0"));
    expect(await page.locator(".sv-w.now").count()).toBe(1);
    expect(await w(key("c2", 0)).evaluate((e) => e.classList.contains("now"))).toBe(true);
    // A repaint keeps it.
    await page.evaluate(() => window.view.update({ marks: new Map([["c2:0", { look: "wavy" }]]) }));
    expect(await w(key("c2", 0)).evaluate((e) => e.classList.contains("now"))).toBe(true);
    await page.evaluate(() => window.view.setPlayhead(null));
    expect(await page.locator(".sv-w.now").count()).toBe(0);
  });

  it("update() repaints only the paragraphs whose marks or text changed", async () => {
    await mount(DOC, { marks: [[key("c1", 2), { look: "wavy", color: "#f0a23a" }]] });
    await page.evaluate(() => {
      const els = window as unknown as { keep: Element[] };
      els.keep = ["c1:0", "c2:0", "c3:0"].map((k) => document.querySelector(`.sv-w[data-k="${k}"]`)!);
    });
    const same = () => page.evaluate(() => (window as unknown as { keep: Element[] }).keep.map((el, i) => el === document.querySelector(`.sv-w[data-k="${["c1:0", "c2:0", "c3:0"][i]}"]`)));
    // A mark in paragraph 2 appears (as the AI finds it): paragraphs 1 and 3 stay as they are.
    await page.evaluate(() => window.view.update({ marks: new Map([["c1:2", { look: "wavy", color: "#f0a23a" }], ["c2:5", { look: "wavy", color: "#c58af9" }]]) }));
    expect(await same()).toEqual([true, false, true]);
    expect(await page.locator(".sv-mark.sv-wavy").count()).toBe(2);
    // The same marks again (a new Map): nothing repaints.
    await page.evaluate(() => window.view.update({ marks: new Map([["c1:2", { look: "wavy", color: "#f0a23a" }], ["c2:5", { look: "wavy", color: "#c58af9" }]]) }));
    await page.evaluate(() => {
      (window as unknown as { keep: Element[] }).keep = ["c1:0", "c2:0", "c3:0"].map((k) => document.querySelector(`.sv-w[data-k="${k}"]`)!);
    });
    await page.evaluate(() => window.view.update({ marks: new Map([["c1:2", { look: "wavy", color: "#f0a23a" }], ["c2:5", { look: "wavy", color: "#c58af9" }]]) }));
    expect(await same()).toEqual([true, true, true]);
    // A new doc where only the last paragraph's text changed (a file got transcribed further): the others are kept.
    await page.evaluate(() => {
      const doc = structuredClone(window.svDoc);
      const last = doc.blocks[2];
      last.tokens = last.tokens.map((k) => (k.key === "c3:1" ? { ...k, text: "vem," } : k));
      doc.tokens = doc.blocks.flatMap((b) => b.tokens);
      window.view.update({ doc });
    });
    expect(await same()).toEqual([true, true, false]);
    expect(await w("c3:1").innerText()).toBe("vem,");
    expect(await page.locator(".sv-para").count()).toBe(3);
    // A file added at the end: a new paragraph, the others kept.
    await page.evaluate(() => {
      const doc = structuredClone(window.svDoc);
      doc.blocks[2].tokens = doc.blocks[2].tokens.map((k) => (k.key === "c3:1" ? { ...k, text: "vem," } : k));
      doc.blocks.push({ assetId: "take3", clipIds: ["c4"], start: 52, tokens: [{ key: "c4:0", kind: "word", text: "Fim.", wordId: 0, assetId: "take3", clipId: "c4", cut: false, srcStart: 0, srcEnd: 0.4, start: 52, end: 52.4 }] });
      doc.tokens = doc.blocks.flatMap((b) => b.tokens);
      window.view.update({ doc });
    });
    expect(await page.locator(".sv-para").count()).toBe(4);
    expect(await page.locator(".sv-file").allInnerTexts()).toEqual(["take1.mp4", "take2.mp4", "take3.mp4"]);
    expect(await page.locator(".sv-time").last().innerText()).toBe("0:52");
    // destroy() takes it all away.
    await page.evaluate(() => window.view.destroy());
    expect(await page.locator(".sv").count()).toBe(0);
  });

  it("10 000 words (60 min) open fast and scroll: paragraphs get their words as they come into view", async () => {
    const words = ["então", "a", "gente", "vai", "falar", "sobre", "edição", "de", "vídeo", "hoje."];
    const text = Array.from({ length: 10_000 }, (_, i) => words[i % words.length]).join(" ");
    const doc = makeDoc([{ asset: "long", clip: "L", start: 0, text }]);
    // The best of three openings: a machine busy with the test files running beside it may be
    // slow once; a real slowdown is slow every time.
    const ms = await page.evaluate((doc) => {
      const out: number[] = [];
      for (let i = 0; i < 3; i++) {
        window.view?.destroy();
        const t0 = performance.now();
        window.view = new window.SV.ScriptView(document.querySelector("#host")!, { doc, onWord: (k) => window.svlog.push(["word", k]) });
        out.push(performance.now() - t0);
      }
      return Math.min(...out);
    }, doc);
    expect(ms).toBeLessThan(150);
    const paras = await page.locator(".sv-para").count();
    expect(paras).toBe(250);
    const drawn = () => page.locator(".sv-w").count();
    const first = await drawn();
    expect(first).toBeGreaterThan(100);
    expect(first).toBeLessThan(1500);
    // The scroller is as tall as the whole text (estimated heights), so the scrollbar is right from the start.
    const tall = await page.evaluate(() => document.querySelector("#scroller")!.scrollHeight);
    expect(tall).toBeGreaterThan(250 * 60);

    // Scroll to the end in steps: each step stays quick. The slowest step of the best of up to
    // three tries, each over a view opened afresh (nothing drawn yet but the first paragraphs).
    const steps = await page.evaluate(async (doc) => {
      const sc = document.querySelector<HTMLElement>("#scroller")!;
      const frame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      let best: number[] | null = null;
      for (let attempt = 0; attempt < 3; attempt++) {
        if (attempt) {
          window.view.destroy();
          sc.scrollTop = 0;
          window.view = new window.SV.ScriptView(document.querySelector("#host")!, { doc, onWord: (k) => window.svlog.push(["word", k]) });
          await frame();
        }
        const out: number[] = [];
        for (let y = 0; y <= sc.scrollHeight; y += 1500) {
          const t0 = performance.now();
          sc.scrollTop = y;
          await frame();
          out.push(performance.now() - t0);
        }
        if (!best || Math.max(...out) < Math.max(...best)) best = out;
        if (Math.max(...out) < 250) break;
      }
      sc.scrollTop = sc.scrollHeight;
      await frame();
      await frame();
      return best!;
    }, doc);
    expect(Math.max(...steps)).toBeLessThan(250);
    const lastKey = doc.tokens[doc.tokens.length - 1].key;
    expect(await w(lastKey).count()).toBe(1);
    expect(await w(lastKey).isVisible()).toBe(true);

    // reveal(): from the end back to a paragraph in the middle, not drawn yet; the playhead mark waits for it.
    await page.evaluate(() => document.querySelector("#scroller")!.scrollTo(0, 0));
    const mid = doc.tokens[5000].key;
    await page.evaluate((k) => {
      window.view.setPlayhead(k);
      window.view.reveal(k);
    }, mid);
    const [r, sc] = await Promise.all([w(mid).boundingBox(), page.locator("#scroller").boundingBox()]);
    expect(r!.y).toBeGreaterThan(sc!.y);
    expect(r!.y + r!.height).toBeLessThan(sc!.y + sc!.height);
    expect(await w(mid).evaluate((e) => e.classList.contains("now"))).toBe(true);
    await w(mid).click();
    expect(await log()).toEqual([["word", mid]]);
    expect(await page.locator(".sv-time").nth(125).innerText()).toBe("33:20");
  });
});
