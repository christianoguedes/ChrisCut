/**
 * The assistant panel while an answer streams: text is drawn once per frame
 * (not per piece), only the end of the message is redrawn (finished blocks keep
 * their elements), the result is the same as drawing the whole message at once,
 * and the list stays where the person scrolled to. Work is counted
 * ("chat.render"), never timed.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { makeSample } from "../examples/make-sample.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import type { Project } from "../src/schema/project.js";
import type { ChatEvent, ChatItem, ChatState } from "../src/server/types.js";
import { markdown, markdownBlocks } from "../web/src/ui/markdown.js";
import { fakeAgent } from "./fake-agent.js";
import { freshDir } from "./helpers.js";

/** The page's window as this file uses it (the automation hook of web/src/main.ts). */
interface W {
  chrisCut: {
    booted: Promise<void>;
    state(): { clips: number };
    perf: { counters(): Record<string, number>; reset(): void };
    chat: { onEvent(ev: ChatEvent): void };
  };
}

/** The markdown of the panel before it was split in blocks, kept as the oracle. */
function markdownReference(src: string): string {
  const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
  const inline = (s: string) =>
    esc(s)
      .replace(/`([^`]+)`/g, "<code>$1</code>")
      .replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>")
      .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, "$1<i>$2</i>");
  const out: string[] = [];
  const blocks = src.split(/```/);
  blocks.forEach((b, i) => {
    if (i % 2) {
      out.push(`<pre>${esc(b.replace(/^[a-z]*\n/, ""))}</pre>`);
      return;
    }
    for (const para of b.split(/\n{2,}/)) {
      const lines = para.split("\n").filter((l) => l.trim());
      if (!lines.length) continue;
      if (lines.every((l) => /^\s*([-*]|\d+\.)\s/.test(l))) {
        const tag = /^\s*\d+\./.test(lines[0]!) ? "ol" : "ul";
        out.push(`<${tag}>${lines.map((l) => `<li>${inline(l.replace(/^\s*([-*]|\d+\.)\s/, ""))}</li>`).join("")}</${tag}>`);
      } else if (/^#{1,4}\s/.test(lines[0]!) && lines.length === 1) out.push(`<h4>${inline(lines[0]!.replace(/^#+\s/, ""))}</h4>`);
      else out.push(`<p>${lines.map(inline).join("<br>")}</p>`);
    }
  });
  return out.join("");
}

/** Deterministic pseudo-random numbers in [0, 1). */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32);
}

const PIECES = ["word ", "**bold** ", "*it* ", "`code` ", "\n", "\n\n", "\n\n\n", "- item ", "1. one ", "# Title", "```", "```ts\n", "`", "``", "*", "<b>&\"", "  ", "x"];
function randomMarkdown(r: () => number, n: number): string {
  let s = "";
  for (let i = 0; i < n; i++) s += PIECES[Math.floor(r() * PIECES.length)];
  return s;
}

/** The panel's way of drawing a growing message, without the DOM: finished blocks are kept, the rest is parsed again. */
function streamed(text: string, cuts: number[]): { html: string; rewrites: number[] } {
  let kept: string[] = [];
  let tail: string[] = [];
  let resume = 0;
  const rewrites: number[] = [];
  for (const end of [...cuts, text.length]) {
    const blocks = markdownBlocks(text.slice(resume, end));
    tail = blocks.map((b) => b.html);
    rewrites.push(tail.length);
    if (blocks.length) {
      kept = kept.concat(tail.slice(0, -1));
      tail = tail.slice(-1);
      resume += blocks[blocks.length - 1]!.start;
    }
  }
  return { html: kept.concat(tail).join(""), rewrites };
}

describe("markdown in blocks", () => {
  it("gives the same HTML as before, for any text", () => {
    const r = rng(7);
    for (let i = 0; i < 400; i++) {
      const src = randomMarkdown(r, 1 + Math.floor(r() * 40));
      expect(markdown(src)).toBe(markdownReference(src));
    }
    const sample = "# T\n\nUm **par** com `code`\ne *mais*\n\n- a\n- b\n\n```ts\nconst a = 1 < 2;\n```\nfim";
    expect(markdown(sample)).toBe(markdownReference(sample));
  });

  it("a block's start is where parsing can resume: the tail alone gives the same blocks", () => {
    const r = rng(11);
    for (let i = 0; i < 300; i++) {
      const src = randomMarkdown(r, 1 + Math.floor(r() * 40));
      const blocks = markdownBlocks(src);
      for (const [k, b] of blocks.entries()) expect(markdownBlocks(src.slice(b.start)).map((x) => x.html)).toEqual(blocks.slice(k).map((x) => x.html));
    }
  });

  it("a message drawn as it grows, cut anywhere, ends as the message drawn at once", () => {
    const r = rng(23);
    for (let i = 0; i < 300; i++) {
      const src = randomMarkdown(r, 5 + Math.floor(r() * 60));
      const cuts = [...new Set(Array.from({ length: Math.floor(r() * 30) }, () => Math.floor(r() * src.length)))].sort((a, b) => a - b);
      expect(streamed(src, cuts).html).toBe(markdownReference(src));
    }
  });
});

/** A long answer: titles, paragraphs, lists and code, enough to overflow the panel. */
function longAnswer(): string {
  const parts: string[] = [];
  for (let i = 0; i < 40; i++) {
    parts.push(`## Section ${i}`);
    parts.push(`Paragraph ${i} with **bold ${i}**, *italic* and \`code_${i}\`.\nA second line, with <angle> & "quotes".`);
    parts.push(`- first of ${i}\n- second of ${i}\n- third`);
    if (i % 4 === 0) parts.push("```ts\nconst n = " + i + ";\n\nif (n < 3) run();\n```");
  }
  return parts.join("\n\n");
}

describe("the panel while an answer streams", () => {
  const agent = fakeAgent();
  let srv: RunningServer;
  let browser: Browser;
  let page: Page;
  const errors: string[] = [];
  const text = longAnswer();
  const STEPS = 300;
  const FRAMES = 30;

  beforeAll(async () => {
    const dir = await freshDir("perf-chat");
    const file = await makeSample(dir, { long: false });
    srv = await startServer({ projectFile: file, port: 0, log: false, agentQuery: agent.query, agentAuthStatus: async () => ({ loggedIn: true, authMethod: "claude.ai" }) });
    browser = await chromium.launch({ args: ["--enable-blink-features=CanvasDrawElement"] });
    page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
    await page.addInitScript(() => localStorage.setItem("chrisCut.chatOpen", "1"));
    await page.goto(srv.url);
    await page.waitForFunction(() => window.chrisCut?.state().clips > 0);
    await page.waitForSelector("#chat .chat-empty");
  });

  afterAll(async () => {
    await browser?.close();
    await srv?.close();
  });

  const base = async () => (await (await fetch(srv.url + "/api/chat")).json()) as ChatState;

  it("a few hundred pieces: one redraw per frame, finished blocks keep their elements, same result as drawn at once", async () => {
    const state = await base();
    const r = await page.evaluate(
      async ({ state, text, STEPS, FRAMES }) => {
        const { chat, perf } = (window as unknown as W).chrisCut;
        const frame = () => new Promise((ok) => requestAnimationFrame(() => ok(null)));
        const list = document.querySelector<HTMLElement>("#chat .chat-list")!;
        const fromBottom = () => list.scrollHeight - list.scrollTop - list.clientHeight;
        chat.onEvent({ op: "state", state: { ...state, items: [{ kind: "user", text: "hello", at: 0 }], busy: true } });
        chat.onEvent({ op: "set", index: 1, item: { kind: "assistant", text: "" } });
        const el = document.querySelector<HTMLElement>("#chat .msg.assistant")!;
        const user = document.querySelector<HTMLElement>("#chat .msg.user")!;
        let removed = 0;
        let records = 0;
        new MutationObserver((list) => {
          for (const m of list) {
            records++;
            removed += m.removedNodes.length;
          }
        }).observe(el, { childList: true });
        perf.reset();
        const size = Math.ceil(text.length / STEPS);
        const perFrame = STEPS / FRAMES;
        let sent = 0;
        let early: Element[] = [];
        let selected = "";
        let pinnedMid = -1;
        let syncDraws = -1;
        for (let f = 0; f < FRAMES; f++) {
          for (let k = 0; k < perFrame; k++) {
            chat.onEvent({ op: "append", index: 1, text: text.slice(sent, sent + size) });
            sent += size;
          }
          // Nothing is drawn while the pieces arrive: the frame does it.
          if (f === 0) syncDraws = perf.counters()["chat.render"] ?? 0;
          await frame();
          if (f === 2) {
            // The first blocks are finished by now: remember them and select text in one.
            early = [...el.children].slice(0, 3);
            const range = document.createRange();
            range.selectNodeContents(early[1]!);
            getSelection()!.removeAllRanges();
            getSelection()!.addRange(range);
            selected = getSelection()!.toString();
          }
          if (f === FRAMES / 2) pinnedMid = fromBottom();
        }
        await frame();
        const renders = perf.counters()["chat.render"] ?? 0;
        const html = el.innerHTML;
        const out = {
          syncDraws,
          renders,
          removed,
          records,
          blocks: el.children.length - 1,
          earlyKept: early.length === 3 && early.every((e, i) => el.children[i] === e),
          selected,
          selectedAfter: getSelection()!.toString(),
          pinnedMid,
          pinnedEnd: fromBottom(),
          overflow: list.scrollHeight - list.clientHeight,
          sameUser: document.querySelector("#chat .msg.user") === user,
          html,
          whole: "",
          wholeIsNew: false,
        };
        // The same message drawn at once (it moves to another place in the list, so it is built again).
        chat.onEvent({ op: "state", state: { ...state, items: [{ kind: "assistant", text }], busy: false } });
        const whole = document.querySelector<HTMLElement>("#chat .msg.assistant")!;
        out.whole = whole.innerHTML;
        out.wholeIsNew = whole !== el;
        return out;
      },
      { state, text, STEPS, FRAMES },
    );
    expect(r.syncDraws).toBe(0);
    // One per frame (a late timer may add one), never one per piece.
    expect(r.renders).toBeGreaterThan(0);
    expect(r.renders).toBeLessThanOrEqual(FRAMES + 2);
    // Each redraw takes out the unfinished last block only.
    expect(r.removed).toBeLessThanOrEqual(r.renders);
    expect(r.blocks).toBeGreaterThan(100);
    expect(r.earlyKept).toBe(true);
    expect(r.selected.length).toBeGreaterThan(5);
    expect(r.selectedAfter).toBe(r.selected);
    expect(r.sameUser).toBe(true);
    // The list followed the text.
    expect(r.overflow).toBeGreaterThan(500);
    expect(r.pinnedMid).toBeLessThan(2);
    expect(r.pinnedEnd).toBeLessThan(2);
    expect(r.wholeIsNew).toBe(true);
    expect(r.html).toBe(r.whole);
    expect(errors).toEqual([]);
  });

  it("scrolling up while it streams is respected; back at the end, the list follows again", async () => {
    const state = await base();
    const r = await page.evaluate(
      async ({ state, text }) => {
        const { chat } = (window as unknown as W).chrisCut;
        const frame = () => new Promise((ok) => requestAnimationFrame(() => ok(null)));
        const list = document.querySelector<HTMLElement>("#chat .chat-list")!;
        const fromBottom = () => list.scrollHeight - list.scrollTop - list.clientHeight;
        const half = Math.floor(text.length / 2);
        chat.onEvent({ op: "state", state: { ...state, items: [{ kind: "user", text: "again", at: 0 }, { kind: "assistant", text: text.slice(0, half) }], busy: true } });
        await frame();
        const start = fromBottom();
        list.scrollTop = 120;
        await frame();
        await frame();
        const size = 60;
        let sent = half;
        for (let f = 0; f < 10; f++) {
          for (let k = 0; k < 5; k++) {
            chat.onEvent({ op: "append", index: 1, text: text.slice(sent, sent + size) });
            sent += size;
          }
          await frame();
        }
        const up = { top: list.scrollTop, fromBottom: fromBottom() };
        // A tool line and the end of the turn do not pull the list down either.
        chat.onEvent({ op: "set", index: 2, item: { kind: "tool", id: "t1", name: "x", summary: "a tool", status: "ok" } as never });
        await frame();
        const afterSet = list.scrollTop;
        list.scrollTop = list.scrollHeight;
        await frame();
        await frame();
        for (let f = 0; f < 5; f++) {
          chat.onEvent({ op: "append", index: 1, text: text.slice(sent, sent + size) });
          sent += size;
          await frame();
        }
        return { start, up, afterSet, end: fromBottom() };
      },
      { state, text },
    );
    expect(r.start).toBeLessThan(2);
    expect(r.up.top).toBe(120);
    expect(r.up.fromBottom).toBeGreaterThan(500);
    expect(r.afterSet).toBe(120);
    expect(r.end).toBeLessThan(2);
  });

  it("a long conversation: a new message, or the server's copy at the end of a turn, redraws only what is new", async () => {
    const state = await base();
    const r = await page.evaluate(
      async ({ state }) => {
        const { chat, perf } = (window as unknown as W).chrisCut;
        const frame = () => new Promise((ok) => requestAnimationFrame(() => ok(null)));
        const items: unknown[] = [];
        for (let i = 0; i < 100; i++) items.push(i % 2 ? { kind: "assistant", text: `answer **${i}**\n\n- a\n- b` } : { kind: "user", text: `question ${i}` });
        const copy = () => JSON.parse(JSON.stringify(items)) as never[];
        chat.onEvent({ op: "state", state: { ...state, items: [], busy: false } });
        perf.reset();
        chat.onEvent({ op: "state", state: { ...state, items: copy(), busy: false } });
        const first = [...document.querySelectorAll("#chat .chat-list > .msg")];
        const built = perf.counters()["chat.render"] ?? 0;
        perf.reset();
        chat.onEvent({ op: "set", index: 100, item: { kind: "user", text: "one more", at: 0 } });
        items.push({ kind: "user", text: "one more", at: 0 });
        await frame();
        const afterSet = perf.counters()["chat.render"] ?? 0;
        perf.reset();
        chat.onEvent({ op: "set", index: 101, item: { kind: "assistant", text: "" } });
        chat.onEvent({ op: "append", index: 101, text: "the **end**" });
        await frame();
        items.push({ kind: "assistant", text: "the **end**" });
        const streamedEl = document.querySelector("#chat .chat-list > .msg:last-child");
        perf.reset();
        // End of the turn: the server sends the whole conversation.
        chat.onEvent({ op: "state", state: { ...state, items: copy(), busy: false } });
        const afterState = perf.counters()["chat.render"] ?? 0;
        const now = [...document.querySelectorAll("#chat .chat-list > .msg")];
        // One item changed in the middle: that one and what follows are drawn again, the ones before stay.
        const changed = copy() as { text: string }[];
        changed[98]!.text = "edited";
        perf.reset();
        chat.onEvent({ op: "state", state: { ...state, items: changed as never[], busy: false } });
        const afterChange = perf.counters()["chat.render"] ?? 0;
        const then = [...document.querySelectorAll("#chat .chat-list > .msg")];
        // Another conversation: everything is new.
        chat.onEvent({ op: "state", state: { ...state, items: [{ kind: "user", text: "other", at: 0 }], busy: false } });
        const other = document.querySelectorAll("#chat .chat-list > .msg").length;
        chat.onEvent({ op: "state", state: { ...state, items: [], busy: false } });
        return {
          built,
          afterSet,
          afterState,
          afterChange,
          count: now.length,
          kept: first.every((e, i) => now[i] === e),
          streamedKept: now[101] === streamedEl,
          keptBefore: then.slice(0, 98).every((e, i) => now[i] === e),
          text98: then[98]!.textContent,
          thenCount: then.length,
          other,
          empty: !!document.querySelector("#chat .chat-empty") && !document.querySelector("#chat .chat-list > .msg"),
        };
      },
      { state },
    );
    expect(r.built).toBe(100);
    expect(r.afterSet).toBe(1);
    expect(r.afterState).toBe(0);
    expect(r.count).toBe(102);
    expect(r.kept).toBe(true);
    expect(r.streamedKept).toBe(true);
    expect(r.afterChange).toBe(4);
    expect(r.keptBefore).toBe(true);
    expect(r.text98).toContain("edited");
    expect(r.thenCount).toBe(102);
    expect(r.other).toBe(1);
    expect(r.empty).toBe(true);
  });

  it("a real turn (fake agent): thinking and text streamed by the server end as the server's copy says", async () => {
    const answer = "Pronto: **feito**.\n\n- um\n- dois\n\n```ts\nconst a = 1;\n```\n\nFim com `código`.";
    agent.script.push([{ thinking: "pensando no pedido", text: answer }]);
    await page.fill("#chat textarea", "faça");
    await page.keyboard.press("Enter");
    await page.waitForSelector("#chat .msg.assistant code");
    await expect.poll(async () => (await base()).busy).toBe(false);
    await expect.poll(() => page.locator("#chat.busy, .chat.busy").count()).toBe(0);
    const items = (await base()).items as ChatItem[];
    const said = items.find((i) => i.kind === "assistant") as { text: string };
    expect(said.text).toBe(answer);
    const html = await page.evaluate(() => {
      const el = document.querySelector<HTMLElement>("#chat .msg.assistant")!.cloneNode(true) as HTMLElement;
      el.querySelector(".msg-acts")!.remove();
      return el.innerHTML;
    });
    const expected = await page.evaluate((h) => {
      const d = document.createElement("div");
      d.innerHTML = h;
      return d.innerHTML;
    }, markdown(answer));
    expect(html).toBe(expected);
    expect(await page.locator("#chat .msg.thinking > div").textContent()).toBe("pensando no pedido");
    expect(errors).toEqual([]);
  });
});

describe("startup", () => {
  const ROOT = path.resolve(import.meta.dirname, "..");
  let browser: Browser;
  const servers: RunningServer[] = [];

  beforeAll(async () => {
    browser = await chromium.launch({ args: ["--enable-blink-features=CanvasDrawElement"] });
  });
  afterAll(async () => {
    await browser?.close();
    for (const s of servers) await s.close();
  });

  /** A sample project with a font in its fonts folder, with or without captions. */
  async function open(name: string, captions: boolean) {
    const dir = await freshDir(name);
    const file = await makeSample(dir, { long: false });
    await mkdir(path.join(dir, "fonts"), { recursive: true });
    await copyFile(path.join(ROOT, "assets", "fonts", "WorkSans-Medium.ttf"), path.join(dir, "fonts", "WorkSans-Medium.ttf"));
    if (!captions) {
      const project = JSON.parse(await readFile(file, "utf8")) as Project;
      project.subtitles.items = [];
      await writeFile(file, JSON.stringify(project, null, 2));
    }
    const srv = await startServer({ projectFile: file, port: 0, log: false });
    servers.push(srv);
    const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
    const requests: string[] = [];
    page.on("request", (r) => requests.push(`${r.method()} ${new URL(r.url()).pathname}`));
    // The project's font is held back until the test lets it through.
    let release = () => {};
    const held = new Promise<void>((ok) => (release = ok));
    let fontAsked = () => {};
    const asked = new Promise<void>((ok) => (fontAsked = ok));
    await page.route("**/fonts/WorkSans-Medium.ttf", async (route) => {
      if (new URL(route.request().url()).pathname.startsWith("/assets/")) return route.continue();
      fontAsked();
      await held;
      await route.continue();
    });
    await page.goto(srv.url);
    const clips = () => page.evaluate(() => (window as unknown as W).chrisCut?.state().clips ?? 0);
    /** The project's font is in the page (the editor's own Work Sans faces are added by URL, with a weight). */
    const hasFont = () => page.evaluate(() => [...document.fonts].some((f) => f.status === "loaded" && /Work Sans Medium/.test(f.family)));
    return { page, requests, release, asked, clips, hasFont };
  }

  it("the project is asked for once, before the editor's code has loaded", async () => {
    const o = await open("perf-chat-boot", true);
    o.release();
    await o.page.waitForFunction(() => (window as unknown as W).chrisCut?.state().clips > 0);
    const project = o.requests.indexOf("GET /api/project");
    // Two chunks are called main-*.js: the page's entry (the boot), then the editor's code it imports.
    const chunks = o.requests.flatMap((r, i) => (/^GET \/assets\/main-.*\.js$/.test(r) ? [i] : []));
    expect(chunks).toHaveLength(2);
    expect(project).toBeGreaterThan(chunks[0]!);
    expect(project).toBeLessThan(chunks[1]!);
    expect(o.requests.filter((r) => r === "GET /api/project")).toHaveLength(1);
    await o.page.close();
  });

  it("without captions the editor shows before the project's fonts arrive; they are loaded when it is ready", async () => {
    const o = await open("perf-chat-boot-plain", false);
    await o.asked;
    // The font is still on its way and the clips are on screen.
    await o.page.waitForFunction(() => (window as unknown as W).chrisCut?.state().clips > 0);
    expect(await o.hasFont()).toBe(false);
    o.release();
    await o.page.evaluate(() => (window as unknown as W).chrisCut.booted);
    expect(await o.hasFont()).toBe(true);
    await o.page.close();
  });

  it("with captions the first frame waits for the fonts (never a caption in another font)", async () => {
    const o = await open("perf-chat-boot-captions", true);
    await o.asked;
    await o.page.waitForFunction(() => !!(window as unknown as W).chrisCut);
    await o.page.waitForTimeout(300);
    expect(await o.clips()).toBe(0);
    o.release();
    await o.page.waitForFunction(() => (window as unknown as W).chrisCut.state().clips > 0);
    expect(await o.hasFont()).toBe(true);
    await o.page.evaluate(() => (window as unknown as W).chrisCut.booted);
    await o.page.close();
  });
});
