/**
 * Frame markup in the editor (docs/PLAN-FRAME-MARKUP.md, packages 5 to 7), in headless
 * Chrome with the FAKE agent: the drawing window (marks as objects, its own undo, text
 * boxes, Back to original), the marked picture attached to the chat and editable until
 * sent, the pictures of the conversation with their pencil and the bigger view, P in
 * Text mode and not in the sequence editor.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { copyFile, mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { makeSample } from "../examples/make-sample.js";
import { t } from "../src/i18n/index.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import type { ChatState } from "../src/server/types.js";
import { fakeAgent } from "./fake-agent.js";
import { TARJA } from "./fixtures/hf-sequences.js";
import { boxOf, closeTextMode, freshDir, openSequence, openTextMode } from "./helpers.js";

const agent = fakeAgent();
let srv: RunningServer;
let browser: Browser;
let page: Page;
const errors: string[] = [];

const get = async <T,>(u: string) => (await (await fetch(srv.url + u)).json()) as T;
const idle = () => expect.poll(async () => (await get<ChatState>("/api/chat")).busy, { timeout: 60_000 }).toBe(false);
const dlg = () => page.locator("dialog.mk-dlg");
const attr = (name: string) => dlg().getAttribute(name);
const marks = () => page.evaluate(() => (window as unknown as { __chrisMarkup: () => Record<string, unknown>[] }).__chrisMarkup());
const handles = () => page.locator("dialog.mk-dlg .mk-handle").count();
const tool = (id: string) => page.locator(`dialog.mk-dlg [data-tool="${id}"]`).click();
const act = (id: string) => page.locator(`dialog.mk-dlg [data-act="${id}"]`).click();

/** Fractions of the stage → page pixels. */
async function at(fx: number, fy: number): Promise<[number, number]> {
  const b = await boxOf(page, "dialog.mk-dlg .mk-stage:not(.loading)");
  return [b.x + fx * b.width, b.y + fy * b.height];
}
async function drag(from: [number, number], to: [number, number]): Promise<void> {
  const a = await at(...from);
  const b = await at(...to);
  await page.mouse.move(a[0], a[1]);
  await page.mouse.down();
  for (let i = 1; i <= 6; i++) await page.mouse.move(a[0] + ((b[0] - a[0]) * i) / 6, a[1] + ((b[1] - a[1]) * i) / 6);
  await page.mouse.up();
}
async function click(p: [number, number], count = 1): Promise<void> {
  const a = await at(...p);
  await page.mouse.click(a[0], a[1], { clickCount: count });
}
/** P with the focus on the page (not in a field), and the window with its frame. */
async function openWithP(): Promise<void> {
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press("p");
  await dlg().waitFor();
  await page.locator("dialog.mk-dlg .mk-stage:not(.loading)").waitFor({ timeout: 60_000 });
}
async function closeDialog(): Promise<void> {
  if (await dlg().count()) await act("cancel");
  await expect.poll(() => dlg().count()).toBe(0);
}
const chips = () => page.locator(".chat .chat-files .chat-img");

beforeAll(async () => {
  const dir = await freshDir("markup-ui");
  const file = await makeSample(path.join(dir, "proj"), { long: false });
  // A HyperFrames animation for the sequence editor: put on the timeline only in that test (a draft still of it would wait for its render).
  const anim = path.join(dir, "proj", "animacoes", "tarja");
  await mkdir(anim, { recursive: true });
  await copyFile(createRequire(import.meta.url).resolve("gsap/dist/gsap.min.js"), path.join(anim, "gsap.min.js"));
  await writeFile(path.join(anim, "index.html"), TARJA);

  srv = await startServer({ projectFile: file, port: 0, log: false, renderHyperframes: false, encoderProbe: async () => false, agentQuery: agent.query, agentAuthStatus: async () => ({ loggedIn: true, authMethod: "claude.ai" }) });
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(() => localStorage.setItem("chrisCut.chatOpen", "1"));
  await page.goto(srv.url);
  await page.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 90_000 });
});

afterAll(async () => {
  await browser?.close();
  await srv?.close();
});

describe("the drawing window", () => {
  it("P opens it over the editor with the frame, paused", async () => {
    await openWithP();
    expect(await page.evaluate(() => (window.chrisCut.engine as unknown as { playing: boolean }).playing)).toBe(false);
    const drawn = await page.evaluate(() => {
      const c = document.querySelector<HTMLCanvasElement>("dialog.mk-dlg .mk-pic")!;
      const d = c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data;
      let lit = 0;
      for (let i = 0; i < d.length; i += 4 * 97) if (d[i] + d[i + 1] + d[i + 2] > 30) lit++;
      return { w: c.width, lit };
    });
    expect(drawn.w).toBeGreaterThan(100);
    expect(drawn.lit).toBeGreaterThan(10);
    expect(await attr("data-marks")).toBe("0");
  });

  it("an arrow is an object: selected, moved by its body, one end by its handle", async () => {
    await drag([0.2, 0.2], [0.6, 0.5]);
    await expect.poll(() => attr("data-marks")).toBe("1");
    expect(await attr("data-selected")).toBe("0");
    expect(await handles()).toBe(2);
    const before = (await marks())[0] as { x1: number; y1: number; x2: number; y2: number };
    // Its body (the middle of the segment): both ends move by the same amount.
    await drag([0.4, 0.35], [0.45, 0.4]);
    const moved = (await marks())[0] as typeof before;
    expect(moved.x1 - before.x1).toBeGreaterThan(0);
    expect(moved.x2 - before.x2).toBeCloseTo(moved.x1 - before.x1, 0);
    expect(moved.y2 - moved.y1).toBeCloseTo(before.y2 - before.y1, 0);
    // The tip's handle: only that end moves.
    const tip = await page.locator('dialog.mk-dlg .mk-handle[data-handle="p2"]').boundingBox();
    await page.mouse.move(tip!.x + 5, tip!.y + 5);
    await page.mouse.down();
    const to = await at(0.8, 0.8);
    await page.mouse.move(to[0], to[1], { steps: 5 });
    await page.mouse.up();
    const resized = (await marks())[0] as typeof before;
    expect(resized.x1).toBe(moved.x1);
    expect(resized.y1).toBe(moved.y1);
    expect(resized.y2).toBeGreaterThan(moved.y2);
    expect(await attr("data-marks")).toBe("1");
  });

  it("a rectangle has eight handles; a colour click recolours the selected mark; Delete removes it", async () => {
    await tool("rect");
    await drag([0.1, 0.6], [0.4, 0.8]);
    await expect.poll(() => attr("data-marks")).toBe("2");
    expect(await attr("data-selected")).toBe("1");
    expect(await handles()).toBe(8);
    await page.locator('dialog.mk-dlg [data-color="#4da3ff"]').click();
    expect(((await marks())[1] as { color: string }).color).toBe("#4da3ff");
    expect(((await marks())[0] as { color: string }).color).toBe("#ff4d4d");
    await page.keyboard.press("Delete");
    await expect.poll(() => attr("data-marks")).toBe("1");
    expect(await attr("data-selected")).toBe("");
  });

  it("text: written in a box, rewritten with a double click, A+ grows it, emptied it goes", async () => {
    await tool("text");
    await click([0.15, 0.9]);
    const input = page.locator("dialog.mk-dlg input.mk-text");
    await input.waitFor();
    await input.fill("logo aqui");
    await input.press("Enter");
    await expect.poll(() => attr("data-marks")).toBe("2");
    const text = (await marks())[1] as { text: string; size: number; x: number; y: number };
    expect(text.text).toBe("logo aqui");
    // A+ grows the selected text.
    expect(await attr("data-selected")).toBe("1");
    await act("text-bigger");
    expect(((await marks())[1] as typeof text).size).toBeGreaterThan(text.size);
    // A double click on it (with another tool) opens its box with the old text.
    await tool("select");
    await click([0.15 + 0.02, 0.9 - 0.01], 2);
    await input.waitFor();
    expect(await input.inputValue()).toBe("logo aqui");
    await input.fill("o logo");
    await input.press("Enter");
    await expect.poll(async () => ((await marks())[1] as typeof text).text).toBe("o logo");
    // Emptied: the mark goes.
    await click([0.17, 0.89], 2);
    await input.waitFor();
    await input.fill("");
    await input.press("Enter");
    await expect.poll(() => attr("data-marks")).toBe("1");
  });

  it("Back to original removes every mark and the window's undo brings them back, not the timeline's", async () => {
    await closeDialog();
    // A change on the timeline first: the window's Ctrl+Z must not undo it.
    await page.evaluate(() => {
      const s = window.chrisCut.store;
      s.apply({ ...s.project, name: "Marcado" });
    });
    await openWithP();
    await drag([0.2, 0.2], [0.5, 0.5]);
    await tool("ellipse");
    await drag([0.6, 0.6], [0.8, 0.8]);
    await expect.poll(() => attr("data-marks")).toBe("2");
    await act("reset");
    await expect.poll(() => attr("data-marks")).toBe("0");
    expect(await page.locator('dialog.mk-dlg [data-act="reset"]').isDisabled()).toBe(true);
    await page.keyboard.press("Control+z");
    await expect.poll(() => attr("data-marks")).toBe("2");
    await page.keyboard.press("Control+z");
    await expect.poll(() => attr("data-marks")).toBe("1");
    await page.keyboard.press("Control+Shift+z");
    await expect.poll(() => attr("data-marks")).toBe("2");
    expect(await page.evaluate(() => window.chrisCut.store.project.name)).toBe("Marcado");
  });

  it("Esc closes it and nothing is attached", async () => {
    await page.keyboard.press("Escape");
    await expect.poll(() => dlg().count()).toBe(0);
    expect(await chips().count()).toBe(0);
  });
});

describe("the marked picture in the chat", () => {
  it("confirm attaches the marked frame; the file has the marks, the clean frame has not", async () => {
    await openWithP();
    await drag([0.1, 0.5], [0.9, 0.5]);
    await expect.poll(() => attr("data-marks")).toBe("1");
    await act("confirm");
    await expect.poll(() => dlg().count()).toBe(0);
    await expect.poll(() => chips().count()).toBe(1);
    const img = chips().first().locator("img");
    await expect.poll(() => img.evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth)).toBeGreaterThan(0);
    // A pixel on the arrow (its middle, picture coordinates): red in the marked file, not in the clean one.
    const pending = await page.evaluate(() => {
      const chat = (window as unknown as { chrisCut: { chat: unknown } }).chrisCut.chat as { attached: { path: string; markup: { original: string; marks: { x1: number; y1: number; x2: number; y2: number }[] } }[] };
      return chat.attached[0];
    });
    const m = pending.markup.marks[0];
    const pixel = (rel: string) =>
      page.evaluate(
        async ({ rel, x, y }) => {
          const b = await (await fetch(`/api/chat/file?path=${encodeURIComponent(rel)}`)).blob();
          const bmp = await createImageBitmap(b);
          const c = document.createElement("canvas");
          c.width = bmp.width;
          c.height = bmp.height;
          const ctx = c.getContext("2d")!;
          ctx.drawImage(bmp, 0, 0);
          return [...ctx.getImageData(x, y, 1, 1).data];
        },
        { rel, x: Math.round((m.x1 + m.x2) / 2), y: Math.round((m.y1 + m.y2) / 2) },
      );
    const marked = await pixel(pending.path);
    expect(marked[0]).toBeGreaterThan(200);
    expect(marked[1]).toBeLessThan(120);
    const clean = await pixel(pending.markup.original);
    expect(clean[0] > 200 && clean[1] < 120 && clean[2] < 120).toBe(false);
    expect(pending.path).toMatch(/^attachments\/frame-\d\d-\d\d-\d\d-\d\d-marked\.png$/);
  });

  it("hover shows pencil and expand; the pencil reopens the same objects and saves over the same file", async () => {
    const chip = chips().first();
    await chip.hover();
    await expect.poll(() => chip.locator('.ci-acts [data-act="img-edit"]').evaluate((e) => getComputedStyle(e.parentElement!).opacity)).toBe("1");
    expect(await chip.locator('.ci-acts [data-act="img-view"]').isVisible()).toBe(true);
    const before = await page.evaluate(() => ((window as unknown as { chrisCut: { chat: unknown } }).chrisCut.chat as { attached: { path: string }[] }).attached[0].path);
    await chip.locator('[data-act="img-edit"]').click();
    await page.locator("dialog.mk-dlg .mk-stage:not(.loading)").waitFor();
    expect(await attr("data-marks")).toBe("1");
    expect(await page.locator('dialog.mk-dlg [data-act="confirm"]').textContent()).toBe(t("markup.save"));
    await tool("rect");
    await drag([0.3, 0.2], [0.5, 0.3]);
    await expect.poll(() => attr("data-marks")).toBe("2");
    await act("confirm");
    await expect.poll(() => dlg().count()).toBe(0);
    await expect.poll(() => page.evaluate(() => ((window as unknown as { chrisCut: { chat: unknown } }).chrisCut.chat as { attached: { markup: { marks: unknown[] } }[] }).attached[0].markup.marks.length)).toBe(2);
    expect(await chips().count()).toBe(1);
    expect(await page.evaluate(() => ((window as unknown as { chrisCut: { chat: unknown } }).chrisCut.chat as { attached: { path: string }[] }).attached[0].path)).toBe(before);
    expect(await chips().first().locator("img").getAttribute("src")).toContain("&v=1");
  });

  it("the chat bar's button does the same as P; remove takes a chip away", async () => {
    await page.locator('.chat .chat-bar [data-act="mark-frame"]').click();
    await page.locator("dialog.mk-dlg .mk-stage:not(.loading)").waitFor({ timeout: 60_000 });
    await drag([0.2, 0.7], [0.4, 0.75]);
    await act("confirm");
    await expect.poll(() => chips().count()).toBe(2);
    await chips().nth(1).hover();
    await chips().nth(1).locator('[data-act="img-remove"]').click();
    await expect.poll(() => chips().count()).toBe(1);
  });

  it("sending: the picture is in the bubble and the model gets the block", async () => {
    agent.script.push([{ text: "vi a marca" }]);
    await page.locator(".chat textarea").fill("tira isso daqui");
    await page.locator(".chat textarea").press("Enter");
    await idle();
    const bubble = page.locator(".chat .msg.user").last();
    await bubble.locator(".chat-img img").waitFor();
    expect(await bubble.locator(".ci-time").count()).toBe(1);
    expect(await chips().count()).toBe(0);
    const prompt = agent.calls.at(-1)!.prompt;
    expect(prompt).toContain("<frame-marks>");
    expect(prompt).toMatch(/1\. arrow, red/);
    expect(prompt).toMatch(/2\. rectangle, red/);
  });

  it("the pencil on a sent picture makes a new attachment; the bubble does not change", async () => {
    const bubble = page.locator(".chat .msg.user").last();
    const src = await bubble.locator(".chat-img img").getAttribute("src");
    await bubble.locator(".chat-img").hover();
    await bubble.locator('[data-act="img-edit"]').click();
    await page.locator("dialog.mk-dlg .mk-stage:not(.loading)").waitFor();
    expect(await attr("data-marks")).toBe("0");
    await drag([0.5, 0.5], [0.7, 0.6]);
    await act("confirm");
    await expect.poll(() => chips().count()).toBe(1);
    expect(await bubble.locator(".chat-img img").getAttribute("src")).toBe(src);
    const pending = await page.evaluate(() => ((window as unknown as { chrisCut: { chat: unknown } }).chrisCut.chat as { attached: { path: string; markup: { original: string; time?: number } }[] }).attached[0]);
    expect(pending.markup.time).toBeTypeOf("number");
    expect(pending.path).not.toBe(src);
    await chips().first().hover();
    await chips().first().locator('[data-act="img-remove"]').click();
  });

  it("a picture the assistant showed gets the same two actions", async () => {
    agent.script.push([{ tools: [{ name: "screenshot", input: { time: 1 } }] }, { text: "pronto" }]);
    await page.locator(".chat textarea").fill("mostre o quadro");
    await page.locator(".chat textarea").press("Enter");
    await idle();
    const shot = page.locator(".chat .msg.tool .chat-img").last();
    await shot.waitFor({ timeout: 30_000 }).catch(async () => {
      // A run of tool steps folds: open it.
      await page.locator(".chat .chat-steps, .chat [data-act='steps']").first().click().catch(() => {});
      await shot.waitFor();
    });
    expect(await shot.locator('.ci-acts [data-act="img-edit"]').count()).toBe(1);
    expect(await shot.locator('.ci-acts [data-act="img-view"]').count()).toBe(1);
  });
});

describe("the bigger view", () => {
  it("a click opens it on that picture; arrows and keys go through the conversation; Edit opens the window", async () => {
    const imgs = page.locator(".chat .chat-list .chat-img img");
    const n = await imgs.count();
    expect(n).toBeGreaterThanOrEqual(2);
    await imgs.first().click();
    const view = page.locator("dialog.iv-dlg");
    await view.waitFor();
    expect(await view.getAttribute("data-index")).toBe("0");
    expect(await view.locator("[data-counter]").textContent()).toBe(t("markup.counter", { i: 1, n }));
    await view.locator('[data-act="next"]').click();
    expect(await view.getAttribute("data-index")).toBe("1");
    await page.keyboard.press("ArrowLeft");
    expect(await view.getAttribute("data-index")).toBe("0");
    await page.keyboard.press("ArrowRight");
    expect(await view.locator("[data-counter]").textContent()).toBe(t("markup.counter", { i: 2, n }));
    await page.keyboard.press("Escape");
    await expect.poll(() => view.count()).toBe(0);
    // Expand then Edit: the viewer closes and the drawing window opens on that picture.
    await imgs.first().click();
    await view.waitFor();
    await view.locator('[data-act="img-edit"]').click();
    await expect.poll(() => view.count()).toBe(0);
    await page.locator("dialog.mk-dlg .mk-stage:not(.loading)").waitFor();
    await closeDialog();
  });
});

describe("where the button is", () => {
  it("in Text mode P opens the window", async () => {
    await openTextMode(page);
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press("p");
    await dlg().waitFor();
    await closeDialog();
    await closeTextMode(page);
  });

  it("inside the sequence editor the button is hidden and P does nothing", async () => {
    await page.evaluate(() => {
      const s = window.chrisCut.store;
      const p = s.project;
      s.apply({
        ...p,
        assets: [...p.assets, { id: "tarja", type: "hyperframes", path: "animacoes/tarja/index.html", name: "tarja" }],
        tracks: [...p.tracks, { id: "v4", name: "Tarja", hidden: false, muted: false, locked: false }],
        clips: [...p.clips, { id: "hf1", asset: "tarja", track: "v4", start: 0, in: 0, out: 3 }],
      } as typeof p);
    });
    await page.locator('[data-clip="hf1"]').waitFor();
    await openSequence(page, "hf1");
    expect(await page.locator("#markFrame").isVisible()).toBe(false);
    await page.keyboard.press("p");
    await page.waitForTimeout(300);
    expect(await dlg().count()).toBe(0);
    expect(errors).toEqual([]);
  });
});
