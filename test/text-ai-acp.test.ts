/**
 * Text AI on the assistant the person chose (src/server/text-ai.ts): with Gemini, Codex or
 * OpenCode in Settings, a translation (the journey's Text step, Text mode's captions) goes to
 * that assistant over ACP, as the journey's planner does, never to a Claude that may not be
 * signed in. The assistant is the scripted ACP agent (test/fake-acp-vision.mjs): never a real CLI.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { copyFile, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { startServer, type RunningServer } from "../src/server/server.js";
import { UserSettings } from "../src/server/settings.js";
import { freshDir } from "./helpers.js";

let srv: RunningServer;

beforeAll(async () => {
  const dir = await freshDir("text-ai-acp");
  const file = path.join(dir, "p.chris");
  await writeFile(file, JSON.stringify({ format: { width: 320, height: 240, fps: 30 }, assets: [], tracks: [{ id: "v1" }], clips: [] }));
  const agentsDir = path.join(dir, "agentes");
  await mkdir(path.join(agentsDir, "gemini", "0.0.1"), { recursive: true });
  await copyFile(path.resolve(import.meta.dirname, "fake-acp-vision.mjs"), path.join(agentsDir, "gemini", "0.0.1", "agent.mjs"));
  await writeFile(path.join(agentsDir, "gemini", "installed.json"), JSON.stringify({ version: "0.0.1", file: "agent.mjs", runner: "node" }));
  await mkdir(path.join(dir, "home", ".gemini"), { recursive: true });
  await writeFile(path.join(dir, "home", ".gemini", "oauth_creds.json"), "{}");
  const settings = await new UserSettings(path.join(dir, "user", "settings.json")).load();
  await settings.update({ agent: "gemini" });
  srv = await startServer({
    projectFile: file,
    port: 0,
    log: false,
    renderHyperframes: false,
    encoderProbe: async () => false,
    settings,
    agentAuthStatus: async () => ({ loggedIn: true }),
    agents: { dir: agentsDir, searchSystem: false, env: {}, home: path.join(dir, "home") },
  });
});

afterAll(async () => {
  await srv?.close();
});

describe("Text AI with an ACP assistant", () => {
  it("translates through the chosen assistant", async () => {
    const r = await fetch(srv.url + "/api/text-ai/translate", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ language: "pt-BR", items: [{ text: "good morning" }, { text: "see you" }] }),
    });
    const body = (await r.json()) as { texts?: string[]; error?: string };
    expect(r.status, body.error).toBe(200);
    expect(body.texts).toEqual(["[acp] good morning", "[acp] see you"]);
  });
});
