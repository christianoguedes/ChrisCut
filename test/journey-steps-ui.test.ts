/**
 * Edit with AI's steps in the real interface, on the case of the owner's e-mail of 22 Dec: one
 * recording with one person and no words, a script of four shots, narration and music. The
 * columns nobody fills are not drawn and each shot has its own picture; the framing opens its
 * window and keeps the height it was given; the caption moves on the preview in the draft
 * (Ctrl+Z takes it back) and the project never changes; a narrated line is added by hand and
 * the voice is chosen by its button; the music by its row, and a file of the
 * person's own never makes the script out of date; the summary comes before the build and is
 * one click away from every step. Scripted plan, FAKE agent, ElevenLabs, catalog and person
 * detector: never the real ones.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { runFfmpeg } from "../src/core/ffmpeg.js";
import { folderName } from "../src/core/folder-names.js";
import type { JourneyDraft } from "../src/core/journey-draft.js";
import { t } from "../src/i18n/index.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import { UserSettings } from "../src/server/settings.js";
import type { VisionQuery } from "../src/server/visual-log-ai.js";
import { fakeAgent } from "./fake-agent.js";
import { freshDir } from "./helpers.js";

const fa = fakeAgent();
const D = 24;
const KEY = "el-steps-1111aaaa";
const line = (n: number, title: string, screen?: string) => ({ id: `b${n}`, title, seconds: 5, shows: "a pessoa trabalhando", how: "plano médio", uses: ["footage"], type: "camera", source: "obra", basis: "material", why: "É o que o material mostra.", ...(screen ? { screen } : {}) });
const planQuery = ((params: { prompt: AsyncIterable<unknown> }) =>
  (async function* () {
    for await (const _ of params.prompt) void _;
    const answer = {
      kind: "footage",
      asked: [
        { field: "narration.on", value: "yes", quote: "narração" },
        { field: "music.on", value: "yes", quote: "música" },
        { field: "captions.on", value: "yes", quote: "legenda" },
        { field: "framing.on", value: "yes", quote: "enquadre" },
      ],
      memory: [],
      suggested: [],
      script: { title: "Um dia de trabalho", idea: "Quatro momentos do dia, um depois do outro.", seconds: 20, layout: "sequence", beats: [line(1, "Chegada"), line(2, "Preparo"), line(3, "Mão na massa"), line(4, "Fim do dia")] },
      ask: null,
    };
    yield { type: "system", subtype: "init", session_id: "p1" };
    yield { type: "result", subtype: "success", is_error: false, result: "", structured_output: answer, session_id: "p1" };
  })()) as unknown as VisionQuery;

const MP3 = Buffer.from("ID3fake-mp3-audio");
const eleven = async (url: string, init: { headers?: Record<string, string> } = {}): Promise<Response> => {
  const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json" } });
  if (url.startsWith("https://storage.example/")) return new Response(MP3, { headers: { "content-type": "audio/mpeg" } });
  if (init.headers?.["xi-api-key"] !== KEY) return json({}, 401);
  const u = new URL(url);
  if (u.pathname === "/v1/user/subscription") return json({ tier: "creator", character_count: 1200, character_limit: 100000 });
  if (u.pathname === "/v1/voices")
    return json({ voices: ["Clara", "Rafael", "Joana"].map((name, i) => ({ voice_id: name.toLowerCase(), name, category: i ? "premade" : "cloned", is_owner: !i, preview_url: `https://storage.example/${name}.mp3`, labels: { gender: i === 1 ? "male" : "female", accent: "brazilian" } })) });
  return json({ voices: [] });
};
const piece = (title: string, feel: string, n: number) => ({ title, uuid: `USUAN110000${n}`, isrc: `USUAN110000${n}`, filename: `${title}.mp3`, length: "00:01:35", bpm: "90", feel, genre: "Contemporary", instruments: "Piano", description: "", uploaded: "2020-01-01 00:00:00", collection: null, video: "", type: null });
const catalog = async (url: string): Promise<Response> => (url.endsWith("pieces.json") ? Response.json([piece("Soft Rain", "Calming", 1), piece("Slow River", "Calming", 2), piece("Bright Day", "Uplifting", 3)]) : new Response("not found", { status: 404 }));

let srv: RunningServer;
let browser: Browser;
let page: Page;
const errors: string[] = [];
const screen = () => page.evaluate(() => window.chrisCut.journey.screen);
const draft = async () => (await page.evaluate(() => window.chrisCut.journey.draft())) as unknown as JourneyDraft;
const go = async (id: string) => {
  await page.evaluate((s) => window.chrisCut.journey.go(s as "script"), id);
  await expect.poll(screen).toBe(id);
};
const project = () => page.evaluate(() => JSON.stringify(window.chrisCut.store.project));
const sizeOf = async (sel: string) => (await page.locator(sel).first().boundingBox())!;
/** Drags from the middle of an element (or from a point inside it) by (dx, dy). */
const drag = async (sel: string, dx: number, dy: number) => {
  const b = await sizeOf(sel);
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width / 2 + dx / 2, b.y + b.height / 2 + dy / 2);
  await page.mouse.move(b.x + b.width / 2 + dx, b.y + b.height / 2 + dy);
  await page.mouse.up();
};

beforeAll(async () => {
  const dir = await freshDir("journey-steps-ui");
  fs.mkdirSync(path.join(dir, "media"), { recursive: true });
  const res = path.join(dir, "resources");
  const music = path.join(res, folderName("music"));
  fs.mkdirSync(music, { recursive: true });
  await Promise.all([
    runFfmpeg(["-f", "lavfi", "-i", `testsrc2=s=320x180:r=30:d=${D}`, "-f", "lavfi", "-i", `anullsrc=r=48000:cl=mono:d=${D}`, "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", path.join(dir, "media", "obra.mp4")]),
    runFfmpeg(["-f", "lavfi", "-i", "sine=f=220:d=8", "-c:a", "libmp3lame", path.join(music, "Minha trilha.mp3")]),
  ]);
  const file = path.join(dir, "obra.chris");
  fs.writeFileSync(
    file,
    JSON.stringify({
      format: { aspect: "4:5", width: 320, height: 400, fps: 30 },
      assets: [{ id: "obra", type: "video", path: "media/obra.mp4" }],
      tracks: [{ id: "v1" }],
      clips: [{ id: "c1", asset: "obra", track: "v1", start: 0, in: 0, out: D }],
      subtitles: { items: [{ start: 0, end: D, text: "Um dia de trabalho" }], style: { fontSize: 28 } },
    }),
  );
  const model = path.join(dir, "fake-yolox.onnx");
  fs.writeFileSync(model, "not a model");
  const settings = await new UserSettings(path.join(dir, "user", "settings.json")).load();
  await settings.addElevenLabsKey(KEY);
  srv = await startServer({
    projectFile: file,
    port: 0,
    log: false,
    renderHyperframes: false,
    encoderProbe: async () => false,
    settings,
    recursosDir: res,
    agentQuery: fa.query,
    journeyPlan: { query: planQuery },
    elevenLabsFetch: eleven as never,
    catalogFetch: catalog as never,
    reframeModel: { override: () => model },
    reframeDetector: () => async () => [[0.4, 0.2, 0.6, 0.98, 0.9]],
  });
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(() => {
    if (localStorage.getItem("chrisCut.chatOpen") === null) localStorage.setItem("chrisCut.chatOpen", "0");
  });
  await page.goto(srv.url);
  await page.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 90_000 });
  await page.locator('.tl-toolbar [data-act="auto-edit"]').click();
  await page.locator('[data-act="request-text"]').fill("enquadre a pessoa, com narração, música e legenda");
  await page.locator('.jm-foot [data-act="propose"]').click();
  await page.waitForFunction(() => !/^(request|waiting)$/.test(window.chrisCut.journey.screen ?? ""), null, { timeout: 60_000 });
});

afterAll(async () => {
  await browser?.close();
  await srv?.close();
});

describe("Edit with AI: the steps of a recording with one person and no speech", () => {
  it("Script: columns with nothing in any line are not drawn, and each shot has its own picture", async () => {
    await go("script");
    await expect.poll(() => page.locator(".jm-beat").count()).toBe(4);
    expect(await page.locator(".jm-beat .jm-c3, .jm-beat .jm-c4").count()).toBe(0);
    expect(await page.locator(".jm-script-cols > span").allTextContents()).toEqual([t("journey.script.col.shot"), t("journey.script.col.sees"), ""]);
    const src = await page.locator(".jm-beat img.jm-thumb").evaluateAll((els) => els.map((e) => (e as HTMLImageElement).src));
    expect(new Set(src).size).toBe(4);
    expect(errors).toEqual([]);
  });

  it("Framing: one person, nobody to choose; a click opens the window and the height given is kept", async () => {
    await go("framing");
    await expect.poll(() => page.locator(".jm-h1").textContent()).toBe(t("journey.framing.titleOne"));
    expect(await page.locator('.jm-main [data-act="follow"], .jm-shot [data-act="shot-person"]').count()).toBe(0);
    const src = await page.locator(".jm-shot-img").evaluateAll((els) => els.map((e) => (e as HTMLImageElement).src));
    expect(new Set(src).size).toBe(4);
    await page.locator('.jm-shot[data-beat="b2"] .jm-shot-frame').click();
    await page.locator("dialog.jm-frame-dlg").waitFor();
    // Closer first: a whole-height frame has nowhere to go up or down.
    await page.locator('[data-act="frame-framing"][data-value="tight"]').click();
    const at = () => page.locator("dialog.jm-frame-dlg .rf-win").evaluate((e) => parseFloat((e as HTMLElement).style.top));
    const before = await at();
    await page.waitForFunction(() => document.querySelector(".jm-frame-dlg")!.getAnimations({ subtree: true }).length === 0);
    await drag('[data-act="frame-grip"]', 0, 60);
    await expect.poll(at).toBeGreaterThan(before + 3);
    await page.locator('[data-act="frame-apply"]').click();
    await page.locator("dialog.jm-frame-dlg").waitFor({ state: "detached" });
    const d = await draft();
    expect(d.framing.shots.b2.offset!.y).toBeGreaterThan(0.02);
    expect(d.framing.shots.b1?.offset).toBeUndefined();
    // Closer only here: the other shots keep the step's framing.
    expect(d.framing.shots.b2.framing).toBe("tight");
    expect(d.fields["framing.framing"].final).not.toBe("tight");
    expect(d.framing.shots.b1?.framing).toBeUndefined();
    // To every shot, from the card's own button; then the default back for one.
    await page.locator('[data-act="shot-adjust"][data-beat="b2"]').click();
    await page.locator('[data-act="frame-apply-all"]').click();
    expect((await draft()).fields["framing.framing"].final).toBe("tight");
    const all = (await draft()).framing.shots;
    expect(Object.values(all).some((s) => s.framing)).toBe(false);
    expect(["b1", "b2", "b3", "b4"].map((b) => all[b].offset)).toEqual(Array(4).fill(d.framing.shots.b2.offset));
    expect(errors).toEqual([]);
  });

  it("Captions: the caption moves on the preview in the draft, Ctrl+Z takes it back, the project is never touched", async () => {
    await go("captions");
    const saved = await project();
    await page.locator(".jm-stage .sub-box").waitFor();
    // The picture under the caption is only looked at: a drag on it selects and moves nothing.
    const st = await sizeOf(".jm-stage #overlay");
    await page.mouse.move(st.x + st.width / 2, st.y + st.height * 0.2);
    await page.mouse.down();
    await page.mouse.move(st.x + st.width / 2 + 40, st.y + st.height * 0.2 + 20);
    await page.mouse.up();
    expect(await project()).toBe(saved);
    const y0 = (await sizeOf(".jm-stage .sub-box")).y;
    await drag(".jm-stage .sub-box", 0, -50);
    await expect.poll(async () => (await sizeOf(".jm-stage .sub-box")).y).toBeLessThan(y0 - 25);
    expect((await draft()).captions.style.y).toBeDefined();
    expect(await project()).toBe(saved);
    await page.locator(".jm-head").click({ position: { x: 700, y: 10 } });
    await page.keyboard.press("Control+z");
    await expect.poll(async () => Math.abs((await sizeOf(".jm-stage .sub-box")).y - y0)).toBeLessThan(3);
    expect(await project()).toBe(saved);
    expect(errors).toEqual([]);
  });

  it("the side column grows with the preview in it and the chat minimises; both are remembered", async () => {
    const side = await sizeOf(".jm-side");
    const stage = await sizeOf(".jm-stage #stage");
    const grip = await sizeOf('[data-act="side-resize"]');
    await page.mouse.move(grip.x + 3, grip.y + 200);
    await page.mouse.down();
    await page.mouse.move(grip.x - 200, grip.y + 200, { steps: 4 });
    await page.mouse.up();
    await expect.poll(async () => (await sizeOf(".jm-side")).width).toBeGreaterThan(side.width + 150);
    await expect.poll(async () => (await sizeOf(".jm-stage #stage")).width).toBeGreaterThan(stage.width + 50);
    await page.locator('.jm-side [data-act="chat-min"]').click();
    await expect.poll(() => page.locator(".jm-side .chat-composer").isVisible()).toBe(false);
    expect(await page.locator(".jm-side .chat-head").isVisible()).toBe(true);
    await go("script");
    expect(await page.locator(".jm-side .chat-composer").isVisible()).toBe(false);
    expect((await sizeOf(".jm-side")).width).toBeGreaterThan(side.width + 150);
    await page.locator('.jm-side [data-act="chat-min"]').click();
    await expect.poll(() => page.locator(".jm-side .chat-composer").isVisible()).toBe(true);
    await page.locator('[data-act="side-resize"]').dblclick();
    await expect.poll(async () => Math.round((await sizeOf(".jm-side")).width)).toBe(Math.round(side.width));
    expect(errors).toEqual([]);
  });

  it("Narration: no line yet: one is written on a shot, and the voice is chosen by its button", async () => {
    await go("narration");
    await expect.poll(() => page.locator('[data-act="narrate-add"]').count()).toBe(4);
    await page.locator('[data-act="narrate-add"][data-beat="b1"]').click();
    await page.locator('[data-act="narrate-text"]').fill("O dia começa cedo.");
    await page.locator('[data-act="narrate-save"]').click();
    await expect.poll(() => page.locator('.jm-nline[data-beat="b1"] .jm-line-text').textContent()).toBe("O dia começa cedo.");
    expect(await page.locator('[data-act="narrate-add"]').count()).toBe(3);
    const b1 = (await draft()).script!.beats[0];
    expect(b1.uses).toContain("narration");
    expect(b1.says).toBe("O dia começa cedo.");
    const other = page.locator('.jm-voice:has([data-act="voice-choose"])').first();
    const id = await other.getAttribute("data-voice");
    await other.locator('[data-act="voice-choose"]').click();
    await expect.poll(async () => (await draft()).fields["narration.voice"]?.final).toBe(id);
    expect(await page.locator(`.jm-voice[data-voice="${id}"] .jm-chosen`).textContent()).toBe(t("journey.chosen"));
    expect(await page.locator('[data-act="voice-now"] b').textContent()).toBe(await page.locator(`.jm-voice[data-voice="${id}"] .jm-voice-name`).textContent());
    // Out again, and back with Ctrl+Z.
    await page.locator('[data-act="line-remove"][data-beat="b1"]').click();
    await expect.poll(() => page.locator('[data-act="narrate-add"]').count()).toBe(4);
    expect((await draft()).script!.beats[0].says).toBeUndefined();
    await page.keyboard.press("Control+z");
    await expect.poll(() => page.locator(".jm-nline").count()).toBe(1);
    expect(errors).toEqual([]);
  });

  it("Music: the tabs change the list, a click on its row chooses a track, the strip on top says which (or that there is none), and an own file never makes the script out of date", async () => {
    await go("music");
    const tab = (v: string) => page.locator(`[data-act="mood"][data-value="${v}"]`);
    await tab("upbeat").click();
    await expect.poll(() => page.locator(".jm-track .jm-track-title").allTextContents()).toEqual(["Bright Day"]);
    await tab("own").click();
    await expect.poll(() => page.locator(".jm-track .jm-track-title").allTextContents()).toEqual(["Minha trilha"]);
    // With none chosen the strip says so; the rows have no button of their own.
    expect(await page.locator(".jm-picked b").textContent()).toBe(t("journey.music.unpicked"));
    expect(await page.locator(".jm-track .jm-choose, .jm-track .jm-chosen").count()).toBe(0);
    await page.locator('.jm-track[data-act="track"]').click();
    await expect.poll(() => page.locator('.jm-track[aria-pressed="true"]').count()).toBe(1);
    await expect.poll(async () => (await draft()).music.track?.title).toBe("Minha trilha");
    expect(await page.locator(".jm-picked b").textContent()).toBe("Minha trilha");
    // Its beat is read from the project's library: the file joins it.
    await expect.poll(() => page.evaluate(() => window.chrisCut.store.project.assets.length)).toBe(2);
    expect(await page.locator('[data-bar="stale"]').count()).toBe(0);
    await tab("none").click();
    await expect.poll(() => page.locator(".jm-tracks").isVisible()).toBe(false);
    expect(await page.locator(".jm-picked b").textContent()).toBe(t("journey.music.off"));
    await tab("own").click();
    await expect.poll(async () => (await draft()).fields["music.on"].final).toBe("yes");
    expect(errors).toEqual([]);
  });

  it("Summary: before the build, every decision opens its step and one click comes back", async () => {
    await go("summary");
    const nums = await page.locator(".jm-rline").count();
    expect(nums).toBe(4);
    expect(await page.locator('.jm-done[data-step="music"] .jm-done-v').textContent()).toContain("Minha trilha");
    expect(await page.locator(".jm-foot .jm-next.build").isVisible()).toBe(true);
    // Values are read from the left, the columns aligned.
    const xs = await page.locator(".jm-done-v").evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().left)));
    expect(new Set(xs).size).toBe(1);
    await page.locator('.jm-done[data-step="framing"]').click();
    await expect.poll(screen).toBe("framing");
    await page.locator('.jm-foot [data-act="to-summary"]').click();
    await expect.poll(screen).toBe("summary");
    await page.locator('.jm-rline[data-beat="b3"] [data-act="line-edit"]').click();
    await expect.poll(screen).toBe("script");
    expect(await page.locator(".jm-beat.open").getAttribute("data-beat")).toBe("b3");
    // The trail keeps what was opened: any step is a click away, the summary too.
    expect(await page.locator('.jm-trail [data-step="music"]').isDisabled()).toBe(false);
    await page.locator('.jm-trail [data-step="summary"]').click();
    await expect.poll(screen).toBe("summary");
    // "Without …" goes on to the next step, not back to the request.
    await page.locator('.jm-done[data-step="music"]').click();
    await expect.poll(screen).toBe("music");
    await page.locator(".jm-foot .jm-remove").click();
    await expect.poll(screen).toBe("captions");
    expect(errors).toEqual([]);
  });
});
