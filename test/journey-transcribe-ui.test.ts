/**
 * Edit with AI's Text step when the speech is transcribed AFTER the step opened (a new video:
 * nothing has a transcript yet). A summary asked in the request is made once the transcript
 * arrives; before, the step only asked for it when the transcript was already there on entry,
 * so a file transcribed right there was shown with the whole talk as it came and no summary.
 * The planner is scripted (`journeyPlan.query`), the assistant is the FAKE agent and the
 * transcription the FAKE whisper-cli: never the real ones.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { chromium, type Browser, type Page } from "playwright";
import { runFfmpeg } from "../src/core/ffmpeg.js";
import { value, type JourneyDraft } from "../src/core/journey-draft.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import { UserSettings } from "../src/server/settings.js";
import type { JobSummary } from "../src/server/types.js";
import type { VisionQuery } from "../src/server/visual-log-ai.js";
import { fakeAgent } from "./fake-agent.js";
import { freshDir } from "./helpers.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const msg = (m: unknown) => m as SDKMessage;
const fa = fakeAgent();
/** The instructions the planner was sent (a summary is one). */
const instructions: string[] = [];

/** A line of the script; `words` only once the summary is made. */
const beat = (words?: { asset: string; from: number; to: number }) => ({
  id: "b1",
  title: "Opening",
  seconds: 4,
  shows: "the talk",
  how: "straight cut",
  uses: ["footage"],
  type: "camera",
  source: "fala",
  ...(words ? { words } : {}),
});

/** The planner: a plan whose script keeps no speech yet, then, asked for a summary, one line with its words. */
const planQuery: VisionQuery = ({ prompt }) =>
  (async function* () {
    let content: { type: string; text?: string }[] = [];
    for await (const m of prompt) content = m.message.content as typeof content;
    const text = content.find((b) => b.type === "text")?.text ?? "";
    const asked = /<instruction>\n([\s\S]*?)\n<\/instruction>/.exec(text)?.[1];
    if (asked) instructions.push(asked);
    const answer = asked
      ? { fields: [], script: { title: "Summary", seconds: 4, layout: "sequence", beats: [beat({ asset: "fala", from: 0, to: 6 })] }, because: "The essential." }
      : { kind: "talk", asked: [], memory: [], suggested: [], script: { title: "Summary", seconds: 4, layout: "sequence", beats: [beat()] }, ask: null };
    yield msg({ type: "system", subtype: "init", session_id: "j1" });
    yield msg({ type: "result", subtype: "success", is_error: false, result: "", structured_output: answer, session_id: "j1" });
  })();

let srv: RunningServer;
let browser: Browser;
let page: Page;
const errors: string[] = [];
const draft = async () => (await page.evaluate(() => window.chrisCut.journey.draft())) as unknown as JourneyDraft;

beforeAll(async () => {
  process.env.CHRIS_WHISPER = path.join(HERE, "fake-whisper.mjs");
  const dir = await freshDir("journey-transcribe-ui");
  fs.mkdirSync(path.join(dir, "media"), { recursive: true });
  await runFfmpeg([
    "-f", "lavfi", "-i", "testsrc2=s=320x180:r=30:d=12", "-f", "lavfi", "-i", "sine=f=330:d=12:sample_rate=48000",
    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", path.join(dir, "media", "fala.mp4"),
  ]);
  const models = path.join(dir, "models");
  fs.mkdirSync(models, { recursive: true });
  fs.writeFileSync(path.join(models, "ggml-test.bin"), "fake model");
  const file = path.join(dir, "fala.chris");
  fs.writeFileSync(file, JSON.stringify({ format: { width: 320, height: 400, fps: 30 }, assets: [{ id: "fala", type: "video", path: "media/fala.mp4" }], tracks: [{ id: "v1" }], clips: [{ id: "c1", asset: "fala", track: "v1", start: 0, in: 0, out: 12 }] }));
  const settings = await new UserSettings(path.join(dir, "user", "settings.json")).load();
  srv = await startServer({
    projectFile: file,
    port: 0,
    log: false,
    renderHyperframes: false,
    encoderProbe: async () => false,
    settings,
    agentQuery: fa.query,
    agentAuthStatus: async () => ({ loggedIn: true, authMethod: "claude.ai" }),
    journeyPlan: { query: planQuery },
    whisper: { dir: models, spec: { name: "test", file: "ggml-test.bin", url: "http://127.0.0.1:9/none", sha1: "0", size: 10 } },
  });
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(() => localStorage.setItem("chrisCut.chatOpen", "0"));
  await page.goto(srv.url);
  await page.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 90_000 });
});

afterAll(async () => {
  await browser?.close();
  await srv?.close();
  delete process.env.CHRIS_WHISPER;
});

describe("Edit with AI: the Text step of a video with no transcript yet", () => {
  it("a summary asked in the request is made when the transcript arrives, once", async () => {
    await page.locator('.tl-toolbar [data-act="auto-edit"]').click();
    await page.locator('[data-act="request-text"]').fill("A 30 s summary of the talk");
    await page.locator('.jm-foot [data-act="propose"]').click();
    await page.waitForFunction(() => !/^(request|waiting)$/.test(window.chrisCut.journey.screen ?? ""), null, { timeout: 60_000 });
    await page.evaluate(() => window.chrisCut.journey.go("text"));
    await page.waitForFunction(() => window.chrisCut.journey.screen === "text");
    expect(value(await draft(), "text.level")).toBe("summary");
    // Nothing to summarise yet: the planner was not asked.
    expect(instructions).toEqual([]);
    // The file is transcribed now, as the step's own button does.
    const job = (await (await fetch(`${srv.url}/api/transcripts/fala`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ engine: "local" }) })).json()) as JobSummary;
    expect(job.id).toBeTruthy();
    // Its words arrive: the summary is asked, and its line keeps a piece of the speech.
    await expect.poll(() => instructions.length, { timeout: 60_000 }).toBe(1);
    expect(instructions[0]).toContain("summary");
    await expect.poll(async () => (await draft()).script?.beats.some((b) => b.words?.asset === "fala"), { timeout: 30_000 }).toBe(true);
    // The transcript's later events (its AI pass ends after the words) do not ask again.
    await expect
      .poll(async () => ((await (await fetch(`${srv.url}/api/jobs/${job.id}`)).json()) as JobSummary).status, { timeout: 60_000 })
      .toBe("done");
    await page.locator(".jm-main").getByText("pessoal", { exact: false }).first().waitFor();
    expect(instructions).toHaveLength(1);
    expect(errors).toEqual([]);
  });
});
