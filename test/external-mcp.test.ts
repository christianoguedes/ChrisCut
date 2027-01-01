/**
 * The editor's tools for programs outside it (src/server/external-mcp.ts): off
 * unless turned on; then a real MCP client, with the key, lists and calls the
 * tools and the change lands in the open project; who is refused (no key, an
 * old key, a web page, another path); a port that is taken; the line in
 * Settings › AI assistants. No assistant runs: the client is the MCP library's.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import http, { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { t } from "../src/i18n/index.js";
import { EXTERNAL_GUIDE_TOOL, EXTERNAL_HIDDEN, EXTERNAL_INSTRUCTIONS } from "../src/server/chat.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import { UserSettings } from "../src/server/settings.js";
import type { ExternalMcpStatus } from "../src/server/types.js";
import type { Project } from "../src/schema/project.js";
import { makeSample } from "../examples/make-sample.js";
import { freshDir } from "./helpers.js";

let srv: RunningServer;
let settings: UserSettings;
let settingsFile: string;
let port = 0;
let browser: Browser;
let page: Page;
const errors: string[] = [];

/** A port nothing listens on right now. */
async function freePort(): Promise<number> {
  const s = createServer();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const p = (s.address() as AddressInfo).port;
  await new Promise<void>((r) => s.close(() => r()));
  return p;
}
const status = async () => (await (await fetch(`${srv.url}/api/settings/external-mcp`)).json()) as ExternalMcpStatus;
const put = async (body: { enabled?: boolean; port?: number }) =>
  fetch(`${srv.url}/api/settings/external-mcp`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const project = async () => ((await (await fetch(`${srv.url}/api/project`)).json()) as { project: Project }).project;

/** One raw request to the listener, with any headers (fetch would not let a test set Host or Origin). */
function raw(o: { port: number; method?: string; path?: string; headers?: Record<string, string>; body?: string }): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port: o.port, method: o.method ?? "POST", path: o.path ?? "/mcp", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...o.headers } }, (res) => {
      let text = "";
      res.on("data", (c) => (text += c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, text }));
    });
    req.on("error", reject);
    req.end(o.body ?? JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }));
  });
}
async function connect(url: string, key: string): Promise<Client> {
  const client = new Client({ name: "outside-test", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { Authorization: `Bearer ${key}` } } }));
  return client;
}
const textOf = (r: unknown) => ((r as { content: { type: string; text?: string }[] }).content.find((c) => c.type === "text")?.text ?? "") as string;

beforeAll(async () => {
  const dir = await freshDir("external-mcp");
  settingsFile = path.join(dir, "config", "settings.json");
  settings = await new UserSettings(settingsFile).load();
  port = await freePort();
  await settings.update({ externalMcpPort: port });
  srv = await startServer({ projectFile: await makeSample(path.join(dir, "projeto"), { long: false }), port: 0, log: false, renderHyperframes: false, encoderProbe: async () => false, settings });
});

afterAll(async () => {
  await browser?.close();
  await srv?.close();
});

describe("the editor's tools for programs outside it", () => {
  it("is off until the person turns it on: nothing listens and there is no key", async () => {
    expect(await status()).toMatchObject({ enabled: false, listening: false, token: null, port, url: `http://127.0.0.1:${port}/mcp` });
    await expect(raw({ port })).rejects.toThrow(/ECONNREFUSED/);
    expect(settings.externalMcpToken).toBeNull();
  });

  it("turned on: it listens on its own fixed port with a key that is a secret", async () => {
    const st = (await (await put({ enabled: true })).json()) as ExternalMcpStatus;
    expect(st).toMatchObject({ enabled: true, listening: true, port });
    expect(st.error).toBeUndefined();
    expect(st.token).toMatch(/^[0-9a-f]{48}$/);
    // The key is kept like the other keys: not in settings.json, not in the settings the page reads.
    expect(await readFile(settingsFile, "utf8")).not.toContain(st.token!);
    expect(existsSync(path.join(path.dirname(settingsFile), "external-mcp"))).toBe(true);
    const view = await (await fetch(`${srv.url}/api/settings`)).text();
    expect(view).not.toContain(st.token!);
    expect(JSON.parse(view).externalMcp).toBe(true);
  });

  it("a program with the key gets the instructions, the guide and the editor's tools, without the chat's own", async () => {
    const st = await status();
    const client = await connect(st.url, st.token!);
    try {
      expect(client.getInstructions()).toBe(EXTERNAL_INSTRUCTIONS);
      const names = (await client.listTools()).tools.map((x) => x.name);
      expect(names.length).toBe(st.tools);
      for (const n of [EXTERNAL_GUIDE_TOOL, "get_project", "patch_project", "update_project", "screenshot", "get_script", "list_skills", "read_skill", "get_capabilities", "render_video"]) expect(names, n).toContain(n);
      for (const n of EXTERNAL_HIDDEN) expect(names, n).not.toContain(n);
      // Every tool the instructions name is there.
      for (const n of EXTERNAL_INSTRUCTIONS.match(/\b[a-z]+_[a-z_]+\b/g) ?? []) expect(names, n).toContain(n);
      // The guide: what the editor's own assistants are told (the rules, this machine, the format manual).
      const guide = textOf(await client.callTool({ name: EXTERNAL_GUIDE_TOOL, arguments: {} }));
      expect(guide).toContain("[For a program connected from outside the editor.]");
      expect(guide).toContain("## The project");
      expect(guide).toContain("What this editor can do here");
      expect(guide).toContain("patch_project");
      expect(guide.length).toBeGreaterThan(20_000);
    } finally {
      await client.close();
    }
  });

  it("a tool call edits the open project through the editor's own path, and a bad one is answered as an error", async () => {
    const st = await status();
    const client = await connect(st.url, st.token!);
    try {
      const before = await project();
      const got = JSON.parse(textOf(await client.callTool({ name: "get_project", arguments: {} }))) as { project?: Project } & Project;
      expect((got.project ?? got).clips.length).toBe(before.clips.length);
      const start = before.clips[0].start;
      const r = await client.callTool({ name: "patch_project", arguments: { ops: [{ op: "replace", path: "/clips/0/start", value: start + 1.5 }] } });
      expect(r.isError).toBeFalsy();
      expect(JSON.parse(textOf(r)).ok).toBe(true);
      await expect.poll(async () => (await project()).clips[0].start).toBe(start + 1.5);
      // A change the project refuses comes back as the tool's error, and nothing changes.
      const bad = await client.callTool({ name: "patch_project", arguments: { ops: [{ op: "replace", path: "/clips/0/start", value: "soon" }] } });
      expect(bad.isError).toBe(true);
      expect((await project()).clips[0].start).toBe(start + 1.5);
      await client.callTool({ name: "patch_project", arguments: { ops: [{ op: "replace", path: "/clips/0/start", value: start }] } });
    } finally {
      await client.close();
    }
  });

  it("refuses a caller without the key, a web page, another address and anything but a POST to /mcp", async () => {
    const st = await status();
    const auth = { authorization: `Bearer ${st.token}` };
    expect((await raw({ port, headers: auth })).status).toBe(200);
    expect((await raw({ port })).status).toBe(401);
    expect((await raw({ port, headers: { authorization: `Bearer ${"0".repeat(48)}` } })).status).toBe(401);
    expect((await raw({ port, headers: { authorization: st.token! } })).status).toBe(401);
    // A page open in a browser always says where it comes from; a name pointed at this computer shows in Host.
    expect((await raw({ port, headers: { ...auth, origin: "https://example.com" } })).status).toBe(403);
    expect((await raw({ port, headers: { ...auth, origin: `http://127.0.0.1:${port}` } })).status).toBe(403);
    expect((await raw({ port, headers: { ...auth, host: `evil.example:${port}` } })).status).toBe(403);
    expect((await raw({ port, headers: { ...auth, host: `localhost:${port}` } })).status).toBe(200);
    expect((await raw({ port, headers: auth, method: "GET" })).status).toBe(405);
    expect((await raw({ port, headers: auth, path: "/api/project", method: "GET" })).status).toBe(404);
    expect((await raw({ port, headers: auth, body: "{not json" })).status).toBe(400);
    // The key of outside programs is not the key of the editor's own assistants, and the other way round.
    const inner = await fetch(`${srv.url}/mcp/editor`, { method: "POST", headers: { "content-type": "application/json", ...auth }, body: "{}" });
    expect(inner.status).toBe(401);
  });

  it("a new key shuts out whoever holds the old one", async () => {
    const old = (await status()).token!;
    const st = (await (await fetch(`${srv.url}/api/settings/external-mcp/token`, { method: "POST" })).json()) as ExternalMcpStatus;
    expect(st.token).toMatch(/^[0-9a-f]{48}$/);
    expect(st.token).not.toBe(old);
    expect((await raw({ port, headers: { authorization: `Bearer ${old}` } })).status).toBe(401);
    expect((await raw({ port, headers: { authorization: `Bearer ${st.token}` } })).status).toBe(200);
  });

  it("a port another program has: on, not listening, and it says why; back on a free port it listens again", async () => {
    const other: Server = createServer((_q, s) => s.end("someone else"));
    await new Promise<void>((r) => other.listen(0, "127.0.0.1", r));
    const taken = (other.address() as AddressInfo).port;
    try {
      const st = (await (await put({ port: taken })).json()) as ExternalMcpStatus;
      expect(st).toMatchObject({ enabled: true, listening: false, port: taken, error: t("externalMcp.portBusy", { port: taken }) });
      // The old port was let go.
      await expect(raw({ port })).rejects.toThrow(/ECONNREFUSED/);
      expect((await put({ port: 80 })).status).toBe(400);
      expect((await put({ port: 4810.5 })).status).toBe(400);
    } finally {
      await new Promise<void>((r) => other.close(() => r()));
    }
    const back = (await (await put({ port })).json()) as ExternalMcpStatus;
    expect(back).toMatchObject({ enabled: true, listening: true, port });
    expect(back.error).toBeUndefined();
  });

  it("turned off: nothing listens, and the key is kept for the next time", async () => {
    const key = (await status()).token!;
    const st = (await (await put({ enabled: false })).json()) as ExternalMcpStatus;
    expect(st).toMatchObject({ enabled: false, listening: false, token: null });
    await expect(raw({ port, headers: { authorization: `Bearer ${key}` } })).rejects.toThrow(/ECONNREFUSED/);
    expect(((await (await put({ enabled: true })).json()) as ExternalMcpStatus).token).toBe(key);
    await put({ enabled: false });
  });
});

describe("Settings › AI assistants › Other programs (MCP)", () => {
  beforeAll(async () => {
    browser = await chromium.launch();
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, permissions: ["clipboard-read", "clipboard-write"] });
    page = await context.newPage();
    page.on("pageerror", (e) => errors.push(e.message));
    await page.addInitScript(() => localStorage.setItem("chrisCut.chatOpen", "0"));
    await page.goto(srv.url);
    await page.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 90_000 });
  });

  it("one switch; on, it shows the state and the address, copies the connection with the key and makes a new key", async () => {
    await page.locator("#settings").click();
    const dlg = page.locator("dialog.settings");
    await dlg.waitFor();
    await dlg.locator('.set-nav-item[data-sec="assistentes"]').click();
    const card = dlg.locator(".xm-card");
    await card.scrollIntoViewIfNeeded();
    expect(await card.locator(".set-row > span").first().textContent()).toBe(t("externalMcp.title"));
    const toggle = card.locator(".xm-switch");
    expect(await toggle.isChecked()).toBe(false);
    // Off: only the switch line.
    expect(await card.locator(".xm-detail").isVisible()).toBe(false);

    await toggle.check();
    const badge = card.locator(".xm-badge");
    await expect.poll(() => badge.getAttribute("data-state")).toBe("ready");
    const st = await status();
    expect(st).toMatchObject({ enabled: true, listening: true });
    expect(await badge.getAttribute("data-tip")).toBe(t("externalMcp.ready", { tools: st.tools }));
    expect(await card.locator(".xm-url").textContent()).toBe(st.url);
    expect(await card.locator(".xm-port").inputValue()).toBe(String(port));
    // The key is never drawn.
    expect(await card.innerHTML()).not.toContain(st.token!);

    await card.locator('[data-act="external-mcp-copy"]').click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain(st.token!);
    const json = JSON.parse(await page.evaluate(() => navigator.clipboard.readText())) as { mcpServers: { chriscut: { type: string; url: string; headers: { Authorization: string } } } };
    expect(json.mcpServers.chriscut).toEqual({ type: "http", url: st.url, headers: { Authorization: `Bearer ${st.token}` } });
    await card.locator('[data-act="external-mcp-command"]').click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(`claude mcp add --transport http chriscut ${st.url} --header "Authorization: Bearer ${st.token}"`);

    page.once("dialog", (d) => void d.accept());
    await card.locator('[data-act="external-mcp-key"]').click();
    await expect.poll(async () => (await status()).token).not.toBe(st.token);
    // What was copied a moment ago no longer opens the door.
    expect((await raw({ port, headers: { authorization: `Bearer ${st.token}` } })).status).toBe(401);

    await toggle.uncheck();
    await expect.poll(async () => (await status()).listening).toBe(false);
    await expect.poll(() => card.locator(".xm-detail").isVisible()).toBe(false);
    expect(errors).toEqual([]);
  });
});
