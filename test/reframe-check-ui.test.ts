/**
 * "Who speaks" and the assistant, in headless Chrome (web/src/ui/reframe-check.ts):
 * when the job leaves a piece whose speaker is not clear and an assistant can
 * take a message, the open conversation gets one message with the
 * `speakerCheck` option (a tag on the bubble, the `<speaker-check>` block for
 * the model); the FAKE agent fixes the piece with `auto_reframe` and the "?"
 * goes. When the assistant is busy, nothing is sent: a toast offers to show
 * the piece. A FAKE detector, a FAKE mouth reader and fake face model files:
 * never a real model, never a real assistant.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { runFfmpeg } from "../src/core/ffmpeg.js";
import { folderName } from "../src/core/folder-names.js";
import type { ReframeDetector } from "../src/core/reframe-analyze.js";
import type { MouthReaderFactory } from "../src/core/reframe-face.js";
import { t, tn } from "../src/i18n/index.js";
import type { Project } from "../src/schema/project.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import { UserSettings } from "../src/server/settings.js";
import { fakeAgent } from "./fake-agent.js";
import { freshDir } from "./helpers.js";

let srv: RunningServer;
let browser: Browser;
let page: Page;
let projFile: string;
const errors: string[] = [];
const agent = fakeAgent();

const LEFT = [0.15, 0.3, 0.35, 0.9, 0.9];
const RIGHT = [0.65, 0.25, 0.85, 0.9, 0.8];
let lastTime = 0;
const fakeDetector: ReframeDetector = async (_rgb, _w, _h, time) => {
  lastTime = time;
  return [RIGHT, LEFT];
};
/** The left person speaks first; after 2 s both mouths move: that piece is not clear. */
const fakeMouth: MouthReaderFactory = () => ({
  read: async (_rgb, _w, _h, boxes) => {
    const swing = Math.round(lastTime * 12) % 2 ? 0.35 : 0.05;
    return boxes.map((b) => (lastTime >= 2 || b[0] < 0.5 ? swing : 0.03));
  },
});

const ONE_CLIP = { id: "s", asset: "w", track: "v1", start: 0, in: 0, out: 4 };
const onDisk = async (): Promise<Project> => JSON.parse(await readFile(projFile, "utf8")) as Project;
const pieces = () => page.evaluate(() => window.chrisCut.store.project.clips.filter((c) => c.asset === "w").sort((a, b) => a.start - b.start));
const busy = () => page.evaluate(async () => ((await (await fetch("/api/chat")).json()) as { busy: boolean }).busy);
/** Back to the one clip "s" (the analysis stays cached). */
async function oneClip(): Promise<void> {
  await page.evaluate((c) => {
    const s = window.chrisCut.store;
    s.apply({ ...s.project, clips: [c as never] });
  }, ONE_CLIP);
  await expect.poll(async () => (await onDisk()).clips.length).toBe(1);
}
const whoSpeaks = () =>
  page.evaluate(async () => (await fetch("/api/reframe/s", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ follow: "speaker" }) })).status);

beforeAll(async () => {
  const dir = await freshDir("reframe-check-ui");
  const media = path.join(dir, "proj", "media");
  await mkdir(media, { recursive: true });
  await runFfmpeg(["-f", "lavfi", "-i", "testsrc2=s=320x180:r=30:d=4", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", path.join(media, "talk.mp4")]);
  projFile = path.join(dir, "proj", "conversa.chris");
  await writeFile(
    projFile,
    JSON.stringify({
      format: { aspect: "9:16", width: 180, height: 320, fps: 30 },
      assets: [{ id: "w", type: "video", path: "media/talk.mp4" }],
      tracks: [{ id: "v1" }],
      clips: [ONE_CLIP],
    }),
  );
  const words = [
    ...["so", "what", "do", "you", "think"].map((text, i) => ({ text, start: 0.2 + i * 0.3, end: 0.4 + i * 0.3, speaker: "speaker_0" })),
    ...["well", "I", "think", "it", "works"].map((text, i) => ({ text, start: 2.2 + i * 0.3, end: 2.4 + i * 0.3, speaker: "speaker_1" })),
  ].map((w, id) => ({ id, type: "word", ...w }));
  const trDir = path.join(dir, "proj", ".chris-cache", folderName("transcripts"));
  await mkdir(trDir, { recursive: true });
  await writeFile(
    path.join(trDir, "w.json"),
    JSON.stringify({ transcript: { assetId: "w", language: "en", duration: 4, words, model: "scribe_v1", engine: "elevenlabs", createdAt: new Date().toISOString() }, analysis: null }),
  );
  const faceDir = path.join(dir, "face");
  await mkdir(faceDir, { recursive: true });
  for (const f of ["face_detector.onnx", "face_landmarks_detector.onnx"]) await writeFile(path.join(faceDir, f), "not a model");
  const fakeModel = path.join(dir, "fake-yolox.onnx");
  await writeFile(fakeModel, "not a model");
  const settings = await new UserSettings(path.join(dir, "user", "settings.json")).load();
  srv = await startServer({
    projectFile: projFile,
    port: 0,
    log: false,
    renderHyperframes: false,
    encoderProbe: async () => false,
    settings,
    agentQuery: agent.query,
    agentAuthStatus: async () => ({ loggedIn: true }),
    reframeModel: { override: () => fakeModel },
    reframeDetector: () => fakeDetector,
    reframeMouth: fakeMouth,
    faceModel: { override: () => faceDir },
  });
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(() => localStorage.setItem("chrisCut.chatOpen", "0"));
  await page.goto(srv.url);
  await page.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 90_000 });
});

afterAll(async () => {
  await browser?.close();
  await srv?.close();
});

describe("Who speaks: the pieces not clear go to the assistant", () => {
  it("the open conversation gets one message with the pieces; the assistant's choice clears the '?'", async () => {
    // The fake assistant answers the check: the right person for the second piece ("s_1"), then a word.
    agent.script.push([{ tools: [{ name: "auto_reframe", input: { clip: "s_1", target: { t: 3, box: RIGHT.slice(0, 4) } } }] }, { text: "The second piece now follows the person on the right." }]);
    const calls = agent.calls.length;
    expect(await whoSpeaks()).toBe(202);
    // The chat opens with the person's message, tagged.
    const tag = page.locator(".msg.user [data-speaker-check]");
    await tag.waitFor({ timeout: 60_000 });
    expect(await tag.textContent()).toBe(t("reframe.checkTag", { n: 1 }));
    expect(await page.locator(".msg.user").last().textContent()).toContain(t("reframe.checkAsk"));
    expect(await page.evaluate(() => document.body.classList.contains("chat-open"))).toBe(true);
    await expect.poll(() => agent.calls.length).toBe(calls + 1);
    expect(agent.calls.at(-1)!.prompt).toContain('<speaker-check>');
    expect(agent.calls.at(-1)!.prompt).toContain('clip "s_1"');
    // The assistant decided: the piece is checked, its "?" is gone.
    await expect.poll(busy).toBe(false);
    await expect.poll(async () => (await pieces()).find((c) => c.id === "s_1")?.reframe?.unsure).toBeUndefined();
    await expect.poll(() => page.locator(".tl-rf-unsure").count()).toBe(0);
    expect((await pieces()).find((c) => c.id === "s_1")!.reframe!.target!.box[0]).toBeCloseTo(RIGHT[0], 3);
    expect(errors).toEqual([]);
  });

  it("with the assistant busy nothing is sent: a toast offers to show the piece", async () => {
    await oneClip();
    // A turn that waits for the person's answer keeps the assistant busy.
    const questions = [{ question: "Which one?", header: "Pick", multiSelect: false, options: [{ label: "A", description: "" }, { label: "B", description: "" }] }];
    agent.script.push([{ tools: [{ name: "AskUserQuestion", input: { questions } }] }, { text: "Ok." }]);
    await page.evaluate(async () => {
      await fetch("/api/chat", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "wait" }) });
    });
    await page.locator(".msg.question.pending").waitFor();
    const calls = agent.calls.length;
    expect(await whoSpeaks()).toBe(202);
    await expect.poll(() => page.locator("#message .message-text").textContent(), { timeout: 60_000 }).toBe(tn("reframe.unsureToast", 1));
    expect(agent.calls.length).toBe(calls);
    expect(await page.locator(".msg.user [data-speaker-check]").count()).toBe(1);
    // "Show" selects the piece; it keeps its "?".
    await page.locator('#message [data-act="reframe-unsure-show"]').click();
    await expect.poll(() => page.evaluate(() => (window.chrisCut.state().selection as { id?: string } | null)?.id)).toBe("s_1");
    expect(await page.locator('[data-clip="s_1"] .tl-rf-unsure').count()).toBe(1);
    await page.evaluate(() => fetch("/api/chat/stop", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }));
    await expect.poll(busy).toBe(false);
    expect(errors).toEqual([]);
  });
});
