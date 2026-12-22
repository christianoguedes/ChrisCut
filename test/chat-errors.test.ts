import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser } from "playwright";
import { readFile } from "node:fs/promises";
import { splitError } from "../web/src/ui/error-text.js";

describe("errors in the chat: the sentence first, the raw part apart", () => {
  it("the JSON of an API error is the detail", () => {
    expect(splitError('API Error: 500 {"type":"error","error":{"message":"Overloaded"}}')).toEqual({
      head: "API Error: 500",
      detail: '{"type":"error","error":{"message":"Overloaded"}}',
    });
  });

  it("a stack under the message is the detail", () => {
    expect(splitError("Cannot read the file\n    at open (fs.js:1:2)")).toEqual({ head: "Cannot read the file", detail: "at open (fs.js:1:2)" });
  });

  it("plain sentences stay whole, on one line or two, and nothing is lost when it is all raw", () => {
    expect(splitError("The key is not valid.")).toEqual({ head: "The key is not valid.", detail: "" });
    expect(splitError("The key is not valid.\nPut another in Settings.")).toEqual({ head: "The key is not valid.\nPut another in Settings.", detail: "" });
    expect(splitError('{"a":1}')).toEqual({ head: '{"a":1}', detail: "" });
  });
});

/** What `itemEl` in web/src/ui/chat.ts makes for a finished tool. */
const TOOL = '<div class="msg tool ok"><span class="ico"><svg class="ii" width="13" height="13" viewBox="0 0 24 24"></svg></span><span>TEXT</span></div>';

describe("a step of the assistant with a long text", () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await chromium.launch();
  });
  afterAll(() => browser?.close());

  it("the icon stays on the text's first line", async () => {
    const css = await readFile(new URL("../web/src/style.css", import.meta.url), "utf8");
    const page = await browser.newPage({ viewport: { width: 420, height: 600 } });
    const text = "Read /home/person/videos/project/a-very-long-folder-name-without-any-space/another-long-name/file.html";
    await page.setContent(`<style>${css}</style><div class="chat" style="width:300px"><div class="chat-list">${TOOL.replace("TEXT", text)}</div></div>`);
    const top = await page.evaluate(() => {
      const row = document.querySelector(".msg.tool")!;
      const icon = row.querySelector("svg")!.getBoundingClientRect();
      const range = document.createRange();
      range.selectNodeContents(row.querySelector("span:last-of-type")!);
      const line = range.getClientRects()[0];
      return { icon: icon.top + icon.height / 2, from: line.top - 2, to: line.bottom + 2, lines: range.getClientRects().length };
    });
    expect(top.icon).toBeGreaterThan(top.from);
    expect(top.icon).toBeLessThan(top.to);
    await page.close();
  });
});
