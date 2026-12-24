/**
 * The assistant at work must not take the page: its text is drawn a few times a second, its steps are
 * one line that opens (web/src/ui/chat-steps.ts), and a paused preview stops drawing (web/src/engine/compositor.ts).
 */
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeSample } from "../examples/make-sample.js";
import type { AgentQuery } from "../src/server/chat.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import type { ChatEvent, ChatState } from "../src/server/types.js";
import { thinkingPeek } from "../web/src/ui/chat-steps.js";
import { freshDir } from "./helpers.js";

let srv: RunningServer;
let browser: Browser;
let page: Page;
const errors: string[] = [];
/** What the scripted assistant sends in the next message. */
let script: () => AsyncGenerator<unknown>;
let release = () => {};

const ev = (event: unknown) => ({ type: "stream_event", parent_tool_use_id: null, event });
async function* grow(id: string, kind: "text" | "thinking", pieces: string[]) {
  yield ev({ type: "message_start", message: { id } });
  yield ev({ type: "content_block_start", index: 0, content_block: { type: kind } });
  for (const p of pieces) yield ev({ type: "content_block_delta", index: 0, delta: kind === "text" ? { type: "text_delta", text: p } : { type: "thinking_delta", thinking: p } });
}
const stop = () => ev({ type: "content_block_stop", index: 0 });
const tool = (id: string, name: string, input: unknown, content: string, is_error = false) => [
  { type: "assistant", parent_tool_use_id: null, message: { id: `m${id}`, role: "assistant", content: [{ type: "tool_use", id, name, input }] } },
  { type: "user", parent_tool_use_id: null, message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, is_error, content }] } },
];
const query = (() =>
  (async function* () {
    yield { type: "system", subtype: "init", session_id: "s" };
    yield* script();
    yield { type: "result", subtype: "success", is_error: false, result: "", session_id: "s" };
  })()) as unknown as AgentQuery;
const send = () => fetch(srv.url + "/api/chat", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "go" }) });
const busy = () => page.locator(".chat.busy").count();

beforeAll(async () => {
  const file = await makeSample(await freshDir("chat-steps-ui"), { long: false });
  srv = await startServer({ projectFile: file, port: 0, log: false, agentQuery: query });
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(() => {
    localStorage.setItem("chrisCut.chatOpen", "1");
    const w = window as unknown as { uploads: number };
    w.uploads = 0;
    const proto = WebGL2RenderingContext.prototype as unknown as { texImage2D: (...a: unknown[]) => void };
    const real = proto.texImage2D;
    proto.texImage2D = function (this: unknown, ...a: unknown[]) {
      w.uploads++;
      return real.apply(this, a);
    };
  });
  await page.goto(srv.url);
  await page.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 90_000 });
}, 120_000);
afterAll(async () => {
  release();
  await browser?.close();
  await srv?.close();
});

describe("the assistant's steps", () => {
  it("the reasoning's line: the latest while it goes on, the beginning afterwards", () => {
    const text = "**Planning the opening**\n\nThe tree lights up first. " + "Then the title comes in, letter by letter, over the snow that keeps falling. " + "The exit is missing.";
    expect(thinkingPeek(text, false)).toBe("Planning the opening");
    expect(thinkingPeek(text, true)).toBe("The exit is missing.");
    expect(thinkingPeek("", true)).toBe("");
  });

  it("one line each, failed ones too; the command and what came back open on a click, and stay open when the turn ends", async () => {
    const wait = new Promise<void>((r) => (release = r));
    script = async function* () {
      yield* tool("1", "Bash", { command: `cat ${"a-long-folder/".repeat(12)}index.html | node check.js` }, "Exit code 1\n<!doctype html><html>", true);
      yield* grow("t", "thinking", ["**Plan**\n\n", "First the tree."]);
      await wait;
      yield stop();
    };
    await send();
    const failed = page.locator("details.msg.tool.error");
    await expect.poll(() => failed.count()).toBe(1);
    // The assistant works on: the reasoning at work says so itself.
    await expect.poll(() => page.locator(".msg.thinking.live .peek").textContent()).toBe("First the tree.");
    expect(await failed.locator(".detail").isVisible()).toBe(false);
    expect(await failed.isVisible()).toBe(true);
    // One line high, with no box of its own.
    expect((await failed.boundingBox())!.height).toBeLessThan(32);
    await failed.locator("summary").click();
    expect(await failed.locator(".call").textContent()).toContain("index.html | node check.js");
    expect(await failed.locator(".detail").textContent()).toContain("<!doctype html>");
    release();
    await expect.poll(busy).toBe(0);
    expect(await failed.evaluate((d) => (d as HTMLDetailsElement).open)).toBe(true);
    expect(await page.locator(".msg.thinking.live").count()).toBe(0);
    expect(await page.locator(".msg.thinking .peek").last().textContent()).toBe("Plan");
    await page.locator(".msg.thinking > summary").last().click();
    await expect.poll(() => page.locator(".msg.thinking .think-body").last().textContent()).toContain("First the tree.");
  });

  it("a long answer arriving letter by letter is drawn a few times, and arrives whole", async () => {
    const wait = new Promise<void>((r) => (release = r));
    const pieces = Array.from({ length: 1500 }, (_, i) => (i % 25 === 24 ? `word${i}.\n\n` : `word${i} `));
    script = async function* () {
      yield* grow("long", "text", pieces);
      await wait;
      yield stop();
    };
    const before = await page.locator(".msg.assistant").count();
    await page.evaluate(() => {
      const w = window as unknown as { draws: number };
      w.draws = 0;
      new MutationObserver(() => w.draws++).observe(document.querySelector(".chat-list")!, { childList: true, subtree: true });
    });
    await send();
    const last = page.locator(".msg.assistant").nth(before);
    await expect.poll(async () => ((await last.textContent({ timeout: 1000 }).catch(() => "")) ?? "").includes("word1499.")).toBe(true);
    // The first paragraph is the same element while the rest arrives (a selection in it survives).
    expect(await last.locator("p").count()).toBe(60);
    expect(await page.evaluate(() => (window as unknown as { draws: number }).draws)).toBeLessThan(300);
    release();
    await expect.poll(busy).toBe(0);
    expect(await last.locator("p").count()).toBe(60);
  });
});

describe("the conversation and its events", () => {
  it("a conversation written before events the page already received neither loses nor repeats their text", async () => {
    // The page's first conversation is written in the middle of an answer and handed over after the rest of it.
    let next: () => void = () => {};
    const step = () => new Promise<void>((r) => (next = r));
    const first = step();
    script = async function* () {
      yield* grow("mid", "text", ["One, "]);
      await first;
      yield ev({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "two, " } });
      yield ev({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "three." } });
      await new Promise<void>((r) => (release = r));
      yield stop();
    };
    const state = async () => (await (await fetch(srv.url + "/api/chat")).json()) as ChatState;
    const lastText = async () => (await state()).items.flatMap((i) => (i.kind === "assistant" ? [i.text] : [])).at(-1);
    const p2 = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await p2.addInitScript(() => localStorage.setItem("chrisCut.chatOpen", "1"));
    let heard = "";
    p2.on("websocket", (ws) => ws.on("framereceived", (f) => (heard += String(f.payload))));
    let handOver: () => void = () => {};
    const handed = new Promise<void>((r) => (handOver = r));
    let held = 0;
    let fetchedAgain = 0;
    p2.on("request", (r) => void (r.method() === "GET" && new URL(r.url()).pathname === "/api/chat" && fetchedAgain++));
    await p2.route("**/api/chat/screen", async (route) => {
      const r = await route.fetch();
      const body = await r.text();
      held++;
      await handed;
      await route.fulfill({ status: 200, contentType: "application/json", body });
    });
    try {
      await send();
      await expect.poll(lastText).toBe("One, ");
      await p2.goto(srv.url);
      await expect.poll(() => held).toBeGreaterThan(0);
      next();
      await expect.poll(() => heard.includes('"three."')).toBe(true);
      handOver();
      await expect.poll(() => p2.locator(".msg.assistant").last().textContent()).toBe("One, two, three.");
      // Still in the middle of the turn: nothing sent the whole conversation meanwhile, and the page knows the assistant works.
      expect(await p2.locator(".chat.busy").count()).toBe(1);
      expect(fetchedAgain).toBe(0);
    } finally {
      next();
      release();
      await p2.close();
    }
    await expect.poll(async () => (await state()).busy).toBe(false);
  });

  it("the server says a turn ended only once the pages were told", async () => {
    const ends: number[] = [];
    const ws = new WebSocket(`${srv.url.replace(/^http/, "ws").replace(/\/$/, "")}/api/events`);
    ws.onmessage = (m) => {
      const e = JSON.parse(String(m.data)) as { type: string; event?: ChatEvent };
      if (e.type === "chat" && e.event?.op === "busy" && !e.event.busy) ends.push(e.event.seq!);
    };
    await new Promise<void>((r, no) => ((ws.onopen = () => r()), (ws.onerror = () => no(new Error("no event socket")))));
    script = async function* () {
      yield* grow("short", "text", ["ok"]);
      yield stop();
    };
    try {
      for (let i = 1; i <= 8; i++) {
        await send();
        let s: ChatState;
        do s = (await (await fetch(srv.url + "/api/chat")).json()) as ChatState;
        while (s.busy);
        await expect.poll(() => ends.length).toBe(i);
        expect(s.seq).toBeGreaterThanOrEqual(ends[i - 1]!);
      }
    } finally {
      ws.close();
    }
  });
});

describe("the preview at rest", () => {
  const uploads = () => page.evaluate(() => (window as unknown as { uploads: number }).uploads);
  const pixels = () =>
    page.evaluate(() => {
      const c = document.getElementById("preview") as HTMLCanvasElement;
      const cv = document.createElement("canvas");
      cv.width = 40;
      cv.height = 40;
      const ctx = cv.getContext("2d")!;
      ctx.drawImage(c, 0, 0, 40, 40);
      return [...ctx.getImageData(0, 0, 40, 40).data];
    });
  const diff = (a: number[], b: number[]) => a.reduce((s, v, i) => s + Math.abs(v - b[i]!), 0) / a.length;

  it("paused, it stops sending the video's frame to the graphics card; a seek draws the new one", async () => {
    await page.evaluate(() => window.chrisCut.seek(0.5));
    await page.evaluate(() => window.chrisCut.engine.ready());
    // Quiet: about one refresh a second instead of sixty (or one per video on screen).
    await expect
      .poll(
        async () => {
          const a = await uploads();
          await page.waitForTimeout(1000);
          return (await uploads()) - a;
        },
        { timeout: 30_000 },
      )
      .toBeLessThan(10);
    const at = await pixels();
    const n = await uploads();
    await page.evaluate(() => window.chrisCut.seek(2.5));
    await page.evaluate(() => window.chrisCut.engine.ready());
    expect(await uploads()).toBeGreaterThan(n);
    expect(diff(await pixels(), at)).toBeGreaterThan(1);
  });

  it("the graphics context lost and back: the preview shows the same picture again", async () => {
    // A moment after a stop the original takes the proxy's place and the picture changes a little
    // (1.25 here): that could fall between the two readings. The proxy stays for both.
    await page.evaluate(() => {
      window.chrisCut.engine.hqWhenPaused = false;
      return window.chrisCut.seek(2.5);
    });
    await page.evaluate(() => window.chrisCut.engine.ready());
    const at = await pixels();
    await page.evaluate(async () => {
      const c = document.getElementById("preview") as HTMLCanvasElement;
      const x = c.getContext("webgl2")!.getExtension("WEBGL_lose_context")!;
      const lost = new Promise((r) => c.addEventListener("webglcontextlost", r, { once: true }));
      x.loseContext();
      await lost;
      await new Promise((r) => setTimeout(r, 50));
      x.restoreContext();
    });
    await expect.poll(async () => diff(await pixels(), at)).toBeLessThan(1);
    expect(errors).toEqual([]);
  });
});
