/**
 * The editor's More actions (E3): ten items in four groups, each opening its tool
 * alone (or acting in place: Hide the jumps, Export subtitles), and Highlights
 * (skeleton cards while the AI looks, then cards; New project writes a project of
 * the stretch only). The AI is mocked in the page: nothing real is called. New
 * project goes through the real server route (POST /api/project/derive) and the
 * file it writes is read back. Also the contextual offers of E1.4.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium, type Browser, type Page, type Request } from "playwright";
import { runFfmpeg } from "../src/core/ffmpeg.js";
import { folderName } from "../src/core/folder-names.js";
import { CACHE_DIR } from "../src/core/proxy.js";
import type { Transcript } from "../src/core/transcript.js";
import { parseProject, type Project } from "../src/schema/project.js";
import { t, tn } from "../src/i18n/index.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import { fakeAgent } from "./fake-agent.js";
import { freshDir, openTextMode } from "./helpers.js";

const TEXTS = ["Olá", "pessoal", "hoje", "vamos", "falar", "de", "edição", "é", "muito", "fácil"];
function transcript(assetId: string, texts: string[]): Transcript {
  return {
    assetId,
    language: "pt",
    duration: 10,
    model: "test",
    createdAt: "2026-01-01T00:00:00Z",
    words: texts.map((text, i) => {
      const start = 0.5 + i * 0.5 + (i >= 5 ? 2 : 0);
      return { id: i, text, start, end: start + 0.4, type: "word" as const };
    }),
  };
}

interface Opened {
  id: string;
  params?: Record<string, unknown>;
}
interface TextModeHook {
  screen: string | null;
  go(screen: string, params?: Record<string, unknown>): void;
  register(m: { id: string; mount(host: HTMLElement, ctx: unknown, params?: Record<string, unknown>): () => void }): void;
}
declare global {
  interface Window {
    __tmm: () => TextModeHook;
    __opened: Opened[];
  }
}

let dir: string;
let srv: RunningServer;
let browser: Browser;
let page: Page;
const errors: string[] = [];

const project = () => page.evaluate(() => window.chrisCut.store.project);
const MORE_ITEMS = ["more-sources", "more-passages", "more-cuts", "more-fit", "more-jumps", "more-style", "more-keywords", "more-languages", "more-highlights", "more-srt"];
const openMore = async () => {
  if ((await page.locator('[data-act="text-more"]').getAttribute("aria-expanded")) !== "true") await page.locator('[data-act="text-more"]').click();
  await page.locator(".tmo-groups").waitFor({ state: "visible" });
};
const backToEditor = async () => {
  await page.evaluate(() => window.__tmm().go("editor"));
  await page.locator(".script-text .w").first().waitFor({ state: "visible" });
};
const word = (text: string) => page.locator(".script-text .w:not(.cut)", { hasText: new RegExp(`^${text}$`) }).first();

beforeAll(async () => {
  dir = await freshDir("text-more-ui");
  const media = path.join(dir, "media");
  await mkdir(media, { recursive: true });
  await runFfmpeg([
    "-f", "lavfi", "-i", "color=c=0x336699:s=320x180:r=30:d=10",
    "-f", "lavfi", "-i", "sine=f=330:d=10:sample_rate=48000",
    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest",
    path.join(media, "fala.mp4"),
  ]);
  await runFfmpeg(["-f", "lavfi", "-i", "sine=f=220:d=4:sample_rate=48000", path.join(media, "musica.wav")]);
  const cache = path.join(dir, CACHE_DIR, folderName("transcripts"));
  await mkdir(cache, { recursive: true });
  await writeFile(path.join(cache, "fala.json"), JSON.stringify({ transcript: transcript("fala", TEXTS), analysis: null }));
  const file = path.join(dir, "Mais.chris");
  await writeFile(
    file,
    JSON.stringify({
      name: "Mais",
      format: { aspect: "16:9", width: 320, height: 180, fps: 30 },
      assets: [
        { id: "fala", type: "video", path: "media/fala.mp4" },
        { id: "musica", type: "audio", path: "media/musica.wav" },
      ],
      tracks: [{ id: "v1" }, { id: "a1" }],
      clips: [
        { id: "c1", asset: "fala", track: "v1", start: 0, in: 0, out: 10 },
        { id: "m", asset: "musica", track: "a1", start: 0, in: 0, out: 4 },
      ],
    }),
  );
  // The fake agent: nothing here may reach the real Claude Code (the AI routes are also mocked per test).
  srv = await startServer({ projectFile: file, port: 0, log: false, renderHyperframes: false, encoderProbe: async () => false, agentQuery: fakeAgent().query, agentAuthStatus: async () => ({ loggedIn: true, authMethod: "claude.ai" }) });
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(() => {
    localStorage.setItem("chrisCut.chatOpen", "0");
    // "Hide the cuts" is on by default; these tests compare clips cut without the zoom.
    if (localStorage.getItem("chrisCut.textPrefs") === null) localStorage.setItem("chrisCut.textPrefs", JSON.stringify({ jumpZoom: false }));
  });
  await page.goto(srv.url);
  await page.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 90_000 });
  // The steps a More item opens are other packages' screens: stand-ins that record how they were opened.
  await page.evaluate(() => {
    window.__tmm = () => (window.chrisCut as unknown as { textMode: TextModeHook }).textMode;
    window.__opened = [];
    for (const id of ["sources", "passages", "cuts", "captions"])
      window.__tmm().register({
        id,
        mount: (host, _ctx, params) => {
          window.__opened.push({ id, params });
          host.append(Object.assign(document.createElement("p"), { className: "fake-step", textContent: id }));
          return () => {};
        },
      });
  });
  await openTextMode(page);
  await page.waitForFunction(() => document.querySelectorAll(".script-text .w").length > 5, null, { timeout: 15000 });
});

afterAll(async () => {
  await browser?.close();
  await srv?.close();
});

describe("More actions (E3)", () => {
  it("has exactly ten items in four groups; Back to the text closes it", async () => {
    await openMore();
    expect(await page.locator('[data-act="text-more"]').getAttribute("aria-expanded")).toBe("true");
    expect(await page.locator(".tmo-group").count()).toBe(4);
    expect(await page.locator(".tmo-group .tmo-head").allTextContents()).toEqual([t("textMore.groupBuild"), t("textMore.groupTrim"), t("textMore.groupCaption"), t("textMore.groupAfter")]);
    expect(await page.locator(".tmo-item").evaluateAll((els) => els.map((e) => e.getAttribute("data-act")))).toEqual(MORE_ITEMS);
    expect(await page.locator(".tmo-group").evaluateAll((els) => els.map((g) => g.querySelectorAll(".tmo-item").length))).toEqual([2, 3, 3, 2]);
    // Every item explains itself in its tooltip, not on screen.
    for (const act of MORE_ITEMS) expect(await page.locator(`.tmo-item[data-act="${act}"]`).getAttribute("data-tip")).toBeTruthy();
    // The panel covers the text; its footer goes back or finishes.
    expect(await page.locator(".script-body").isVisible()).toBe(false);
    expect(await page.locator('[data-act="more-finish"]').textContent()).toBe(t("textShell.finish"));
    await page.locator('[data-act="more-back"]').click();
    expect(await page.locator(".script-body").isVisible()).toBe(true);
    expect(await page.locator('[data-act="text-more"]').getAttribute("aria-expanded")).toBe("false");
  });

  it("each tool item opens its tool alone", async () => {
    const cases: [string, Opened][] = [
      ["more-sources", { id: "sources", params: { alone: true } }],
      ["more-passages", { id: "passages", params: { alone: true, assetId: "fala" } }],
      ["more-cuts", { id: "cuts", params: { alone: true } }],
      ["more-fit", { id: "cuts", params: { alone: true, level: "summary" } }],
      ["more-style", { id: "captions", params: { alone: true } }],
    ];
    for (const [act, want] of cases) {
      await openMore();
      await page.evaluate(() => (window.__opened = []));
      await page.locator(`.tmo-item[data-act="${act}"]`).click();
      // Two files: which one.
      if (act === "more-passages") {
        expect(await page.locator(".ctx-menu .ctx-item").allTextContents()).toEqual(["fala.mp4", "musica.wav"]);
        await page.locator(".ctx-menu .ctx-item", { hasText: "fala.mp4" }).click();
      }
      await expect.poll(() => page.evaluate(() => window.__tmm().screen)).toBe(want.id);
      expect(await page.evaluate(() => window.__opened)).toEqual([want]);
      await backToEditor();
    }
    // Keywords and other languages: the captions list (E2), the panel closed.
    await openMore();
    await page.locator('.tmo-item[data-act="more-keywords"]').click();
    expect(await page.evaluate(() => window.__tmm().screen)).toBe("editor");
    // The Captions tab; the tab switch brings the text back.
    await expect.poll(() => page.locator("[data-act=text-tab][data-tab=captions]").getAttribute("aria-checked")).toBe("true");
    expect(await page.locator(".tmo").isVisible()).toBe(false);
    await page.locator("[data-act=text-tab][data-tab=cut]").click();
    await expect.poll(() => page.locator(".script-body").isVisible()).toBe(true);
  });

  it("Hide the cuts zooms the cuts made by text in one edit, and takes it away again", async () => {
    // A cut made by text: a jump between two pieces of the same file.
    await word("hoje").click();
    await page.keyboard.press("Shift+ArrowRight");
    await page.keyboard.press("Shift+ArrowRight");
    await page.keyboard.press("Delete");
    await expect.poll(async () => (await project()).clips.filter((c) => c.asset === "fala").length).toBe(2);
    const cut = await project();
    await openMore();
    expect(await page.locator('.tmo-item[data-act="more-jumps"]').getAttribute("aria-checked")).toBe("false");
    await page.locator('.tmo-item[data-act="more-jumps"]').click();
    await expect.poll(async () => (await project()).clips.some((c) => c.autoZoom)).toBe(true);
    expect(await page.locator('.tmo-item[data-act="more-jumps"]').getAttribute("aria-checked")).toBe("true");
    // One undo takes the whole zoom away.
    await page.evaluate(() => window.chrisCut.store.undo());
    await expect.poll(async () => (await project()).clips).toEqual(cut.clips);
    await page.locator('.tmo-item[data-act="more-jumps"]').click();
    await expect.poll(async () => (await project()).clips.some((c) => c.autoZoom)).toBe(true);
    await page.locator('.tmo-item[data-act="more-jumps"]').click();
    await expect.poll(async () => (await project()).clips).toEqual(cut.clips);
    await page.locator('[data-act="more-back"]').click();
    await page.evaluate(() => window.chrisCut.store.undo());
    await page.evaluate(() => window.chrisCut.store.undo());
    await page.evaluate(() => window.chrisCut.store.undo());
    await expect.poll(async () => (await project()).clips.filter((c) => c.asset === "fala").length).toBe(1);
  });

  it("Export subtitles downloads the captions as .srt (and says so when there are none)", async () => {
    await openMore();
    await page.locator('.tmo-item[data-act="more-srt"]').click();
    await expect.poll(() => page.locator("#message .message-text").textContent()).toBe(t("textMore.noCaptions"));
    await page.evaluate(() => (window.chrisCut.text as unknown as { makeCaptions(): void }).makeCaptions());
    await expect.poll(async () => (await project()).subtitles.items.length).toBeGreaterThan(0);
    await openMore();
    const [download] = await Promise.all([page.waitForEvent("download"), page.locator('.tmo-item[data-act="more-srt"]').click()]);
    expect(download.suggestedFilename()).toBe("Mais.srt");
    const srt = await readFile((await download.path())!, "utf8");
    expect(srt).toContain("-->");
    expect(srt).toContain("Olá");
    await page.locator('[data-act="more-back"]').click();
    await page.evaluate(() => window.chrisCut.store.undo());
    await expect.poll(async () => (await project()).subtitles.items.length).toBe(0);
  });
});

describe("Highlights (E3)", () => {
  it("a failure shows in the skeleton with Retry and a way back", async () => {
    await page.route("**/api/text-ai/highlights", (route) => route.fulfill({ status: 500, json: { error: "boom" } }));
    await openMore();
    await page.locator('.tmo-item[data-act="more-highlights"]').click();
    await page.locator(".tmo-hl .ab-skel.failed").waitFor({ state: "visible" });
    expect(await page.locator('.tmo-hl [data-act="busy-retry"]').isVisible()).toBe(true);
    await page.locator('.tmo-hl [data-act="more-back-fail"]').click();
    expect(await page.locator(".script-body").isVisible()).toBe(true);
    await page.unroute("**/api/text-ai/highlights");
  });

  it("shows skeleton cards while the AI looks, then the cards; New project writes the stretch only", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const asked: { revision?: string; count?: number }[] = [];
    await page.route("**/api/text-ai/highlights", async (route) => {
      const body = route.request().postDataJSON() as { revision?: string };
      asked.push(body);
      await gate;
      // Indices of the default script: Olá(0) pessoal(1) hoje(2) vamos(3).
      await route.fulfill({ json: { job: "x", revision: body.revision, items: [{ title: "Abertura", from: 0, to: 3, quote: "Olá pessoal hoje vamos" }] } });
    });
    // What the page sends to the real derive route (the request is not touched).
    const derived: { name: string; project: Project }[] = [];
    const onRequest = (r: Request) => {
      if (r.url().endsWith("/api/project/derive") && r.method() === "POST") derived.push(r.postDataJSON());
    };
    page.on("request", onRequest);
    // After the failure, opening Highlights asks again.
    await openMore();
    await page.locator('.tmo-item[data-act="more-highlights"]').click();
    await page.locator(".tmo-hl .ab-skel:not(.failed)").waitFor({ state: "visible" });
    expect(await page.locator(".tmo-hl .ab-skel-card").count()).toBe(3);
    expect(await page.locator(".tmo-title").textContent()).toBe(tn("textMore.title", 3));
    await expect.poll(() => asked.length).toBe(1);
    // 6.4: `{ revision, count: 3 }`, the revision of the script as the server has it.
    const { revision } = await page.evaluate(() => fetch("/api/text-ai/revision").then((r) => r.json() as Promise<{ revision: string }>));
    expect(asked[0]).toMatchObject({ count: 3, revision });
    release();
    await page.locator(".tmo-card").first().waitFor({ state: "visible" });
    expect(await page.locator(".tmo-card").count()).toBe(1);
    expect(await page.locator(".tmo-title").textContent()).toBe(tn("textMore.title", 1));
    expect(await page.locator(".tmo-card .tmo-card-title").textContent()).toBe("Abertura");
    expect(await page.locator(".tmo-hl .ab-skel").count()).toBe(0);
    // Hovering a card shows its stretch on the compact timeline.
    await page.locator(".tmo-card").hover();
    await expect.poll(() => page.locator("#textMode .tt-sel").isVisible()).toBe(true);
    // New project: the stretch only, from 0, without this project's view state.
    await page.locator('.tmo-card [data-act="hl-new"]').click();
    await expect.poll(() => derived.length).toBe(1);
    expect(derived[0].name).toBe("Abertura");
    const p = derived[0].project;
    expect(p.name).toBe("Abertura");
    const speech = p.clips.filter((c) => c.asset === "fala");
    expect(speech.length).toBe(1);
    expect(speech[0].start).toBe(0);
    const len = speech[0].out! - speech[0].in;
    // "Olá" (0.5 s) to "vamos" (2.4 s), with a little air around them.
    expect(len).toBeGreaterThan(1.8);
    expect(len).toBeLessThan(2.4);
    expect(speech[0].in).toBeGreaterThan(0.2);
    expect(speech[0].in).toBeLessThan(0.5);
    expect(p.clips.every((c) => c.start >= 0)).toBe(true);
    await expect.poll(() => page.locator('.tmo-card [data-act="hl-open"]').count()).toBe(1);
    page.off("request", onRequest);
    // The server wrote the stretch as a project file next to this one, valid, and did not open it.
    const onDisk = parseProject(JSON.parse(await readFile(path.join(dir, "Abertura.chris"), "utf8")));
    expect(onDisk.name).toBe("Abertura");
    expect(onDisk.clips).toEqual(parseProject(p).clips);
    expect(onDisk.assets.find((a) => a.id === "fala")?.path).toBe("media/fala.mp4");
    expect(path.basename(await page.evaluate(() => fetch("/api/project").then((r) => r.json() as Promise<{ file: string }>).then((s) => s.file)))).toBe("Mais.chris");
    expect(await page.locator("#message .message-text").textContent()).toBe(t("textMore.created", { name: "Abertura" }));
    // The project here did not change.
    expect((await project()).clips.find((c) => c.id === "c1")).toMatchObject({ start: 0, in: 0, out: 10 });
    // Back in the text, the offer brings them back (E1.4); the file with no transcript is offered too.
    await page.locator('[data-act="more-back"]').click();
    expect(await page.locator('.te-offers [data-act="offer-highlights"]').textContent()).toBe(tn("textMore.title", 1));
    expect(await page.locator('.te-offers [data-act="offer-transcribe"]').getAttribute("data-asset")).toBe("musica");
    expect(await page.locator(".te-offers > *").count()).toBeLessThanOrEqual(2);
    await page.locator('[data-act="offer-highlights"]').click();
    expect(await page.locator(".tmo-card").count()).toBe(1);
    // Found once: opening them again does not ask the AI again.
    expect(asked).toHaveLength(1);
    await page.locator('[data-act="more-back"]').click();
    await page.unroute("**/api/text-ai/highlights");
    expect(errors).toEqual([]);
  });

  it("＋ finds others next to the ones found; each card shows its score, the reason in the tooltip, best first", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const asked: { count?: number; avoid?: { from: number; to: number }[] }[] = [];
    await page.route("**/api/text-ai/highlights", async (route) => {
      const body = route.request().postDataJSON() as { revision?: string; count?: number; avoid?: { from: number; to: number }[] };
      asked.push(body);
      await gate;
      await route.fulfill({
        json: {
          job: "x",
          revision: body.revision,
          items: [
            { title: "Meio", from: 9, to: 9, quote: "fácil", score: 40 },
            { title: "Final", from: 6, to: 8, quote: "edição é muito", score: 91, reason: "Opens with a promise and closes the idea." },
          ],
        },
      });
    });
    await openMore();
    await page.locator('.tmo-item[data-act="more-highlights"]').click();
    // The one found before has no score (an answer without one): no mark, nothing asked.
    expect(await page.locator(".tmo-card").count()).toBe(1);
    expect(await page.locator(".tmo-score").count()).toBe(0);
    const more = page.locator('.tmo-hl [data-act="hl-more"]');
    expect(await more.getAttribute("data-tip")).toBe(t("textMore.moreTip"));
    await more.click();
    // While it looks: the card found stays, three grey ones under it, and no second "more".
    await page.locator(".tmo-hl .ab-skel:not(.failed)").waitFor({ state: "visible" });
    expect(await page.locator(".tmo-hl .ab-skel-card").count()).toBe(3);
    expect(await page.locator(".tmo-card .tmo-card-title").allTextContents()).toEqual(["Abertura"]);
    expect(await more.count()).toBe(0);
    await expect.poll(() => asked.length).toBe(1);
    // It names what was found, so others come back.
    expect(asked[0]).toMatchObject({ count: 3, avoid: [{ from: 0, to: 3 }] });
    release();
    await expect.poll(() => page.locator(".tmo-card").count()).toBe(3);
    expect(await page.locator(".tmo-hl .ab-skel").count()).toBe(0);
    // Best first; the one without a score last.
    expect(await page.locator(".tmo-card .tmo-card-title").allTextContents()).toEqual(["Final", "Meio", "Abertura"]);
    expect(await page.locator(".tmo-title").textContent()).toBe(tn("textMore.title", 3));
    const marks = page.locator(".tmo-score");
    expect(await marks.allTextContents()).toEqual(["91", "40"]);
    expect(await marks.nth(0).getAttribute("class")).toContain("high");
    expect(await marks.nth(0).getAttribute("data-tip")).toBe(t("textMore.scoreWhy", { reason: "Opens with a promise and closes the idea." }));
    expect(await marks.nth(1).getAttribute("class")).toContain("low");
    expect(await marks.nth(1).getAttribute("data-tip")).toBe(t("textMore.scoreTip"));
    // The project the first one became is still its own.
    expect(await page.locator('.tmo-card [data-act="hl-open"]').count()).toBe(1);
    expect(await page.locator('.tmo-card [data-act="hl-new"]').count()).toBe(2);

    // A "more" that fails keeps what is there and says why.
    await page.unroute("**/api/text-ai/highlights");
    await page.route("**/api/text-ai/highlights", (route) => route.fulfill({ status: 502, json: { error: "the AI failed" } }));
    await page.locator('.tmo-hl [data-act="hl-more"]').click();
    await expect.poll(() => page.locator("#message .message-text").textContent()).toBe("the AI failed");
    expect(await page.locator(".tmo-card").count()).toBe(3);
    expect(await page.locator('.tmo-hl [data-act="hl-more"]').count()).toBe(1);
    await page.locator('[data-act="more-back"]').click();
    await page.unroute("**/api/text-ai/highlights");
    expect(errors).toEqual([]);
  });
});
