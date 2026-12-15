/** Exploration: how long the preview shows no caption after captions are created. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { runFfmpeg } from "../src/core/ffmpeg.js";
import { folderName } from "../src/core/folder-names.js";
import { CACHE_DIR } from "../src/core/proxy.js";
import type { Transcript } from "../src/core/transcript.js";
import type { Project } from "../src/schema/project.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import { UserSettings } from "../src/server/settings.js";
import { closeTextMode, freshDir, openTextMode } from "./helpers.js";

const N = 700;
const WORDS = Array.from({ length: N }, (_, i) => `palavra${i}`);
const transcript: Transcript = {
  assetId: "fala",
  language: "pt",
  duration: 320,
  model: "test",
  createdAt: "2026-01-01T00:00:00Z",
  words: WORDS.map((text, i) => ({ id: i, text, start: 0.2 + i * 0.45, end: 0.6 + i * 0.45, type: "word" as const })),
};

let dir: string;
let srv: RunningServer;
let browser: Browser;
let page: Page;
const errors: string[] = [];

declare global {
  interface Window {
    __capLog: { t: number; s: string }[];
    __capProbe: () => string;
  }
}

beforeAll(async () => {
  dir = await freshDir("captions-preview-ui");
  const media = path.join(dir, "media");
  await mkdir(media, { recursive: true });
  await runFfmpeg([
    "-f", "lavfi", "-i", "color=c=0x336699:s=1080x1920:r=30:d=320",
    "-f", "lavfi", "-i", "sine=f=330:d=320:sample_rate=48000",
    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest",
    path.join(media, "fala.mp4"),
  ]);
  const cache = path.join(dir, CACHE_DIR, folderName("transcripts"));
  await mkdir(cache, { recursive: true });
  await writeFile(path.join(cache, "fala.json"), JSON.stringify({ transcript, analysis: null }));
  const file = path.join(dir, "Legendas.chris");
  await writeFile(
    file,
    JSON.stringify({
      format: { aspect: "9:16", width: 1080, height: 1920, fps: 30 },
      assets: [{ id: "fala", type: "video", path: "media/fala.mp4" }],
      tracks: [{ id: "v1" }],
      clips: [{ id: "c1", asset: "fala", track: "v1", start: 0, in: 0, out: 318 }],
    }),
  );
  const settings = await new UserSettings(path.join(dir, "user", "settings.json")).load();
  srv = await startServer({ projectFile: file, port: 0, log: false, settings, renderHyperframes: false, encoderProbe: async () => false });
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1360, height: 900 } });
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("dialog", (d) => void d.accept());
  await page.addInitScript(() => {
    localStorage.setItem("chrisCut.chatOpen", "0");
    window.__capLog = [];
    window.__capProbe = () => {
      const box = document.querySelector<HTMLElement>(".subtitle-layer");
      if (!box) return "nobox";
      const vis = (w: HTMLElement) => {
        const r = w.getBoundingClientRect();
        let o = 1;
        for (let n: HTMLElement | null = w; n; n = n.parentElement) {
          const cs = (n.ownerDocument.defaultView ?? window).getComputedStyle(n);
          if (cs.visibility === "hidden" || cs.display === "none") return false;
          o *= Number(cs.opacity);
        }
        return r.width > 0 && o > 0.5;
      };
      const dom = [...box.querySelectorAll<HTMLElement>(".w")].some(vis);
      const frames = [...box.querySelectorAll<HTMLIFrameElement>("iframe.captions-frame")];
      const fr = frames.some((f) => getComputedStyle(f).visibility !== "hidden" && [...(f.contentDocument?.querySelectorAll<HTMLElement>(".w") ?? [])].some(vis));
      return `${dom ? "dom" : ""}${fr ? "frame" : ""}` || `none(ghost=${box.classList.contains("ghost")},frames=${frames.length})`;
    };
    const loop = () => {
      const s = window.__capProbe?.() ?? "";
      const log = window.__capLog;
      if (!log.length || log[log.length - 1].s !== s) log.push({ t: Math.round(performance.now()), s });
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  });
  await page.goto(srv.url);
  await page.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 90_000 });
}, 180_000);

afterAll(async () => {
  await browser?.close();
  await srv?.close();
});

const project = () => page.evaluate(() => window.chrisCut.store.project) as Promise<Project>;
const mark = (s: string) => page.evaluate((x) => void window.__capLog.push({ t: Math.round(performance.now()), s: `--- ${x}` }), s);
const out: string[] = [];
const say = (...a: unknown[]) => void out.push(a.join(" "));
const dump = async (label: string) => { say(label, (await page.evaluate(() => window.__capLog)).map((e) => `${e.t}:${e.s}`).join("\n")); await writeFile(path.join(dir, "log.txt"), out.join("\n")); };

describe("explore", () => {
  it("text mode journey → timeline", async () => {
    await page.evaluate(() => window.chrisCut.seek(3.05));
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
    await openTextMode(page);
    say("screen", await page.evaluate(() => (window.chrisCut as unknown as { textMode: { screen: string } }).textMode.screen));
    const scr = () => page.evaluate(() => (window.chrisCut as unknown as { textMode: { screen: string; isOpen: boolean } }).textMode.screen + "/" + (window.chrisCut as unknown as { textMode: { isOpen: boolean } }).textMode.isOpen);
    for (let i = 0; i < 6; i++) {
      const next = page.locator('#textMode [data-act="journey-next"]');
      if (!(await next.isVisible())) break;
      await mark(`next ${i} from ${await scr()}`);
      await next.click();
      await page.waitForTimeout(6000);
      say("after next", i, await scr(), "items", (await project()).subtitles.items.length);
      await page.screenshot({ path: path.join(dir, `step${i}.png`) });
    }
    await mark("close");
    await closeTextMode(page);
    await mark("closed");
    await page.waitForTimeout(8000);
    const p = await project();
    say("items", p.subtitles.items.length, "time", await page.evaluate(() => window.chrisCut.state().time));
    await page.screenshot({ path: path.join(dir, "timeline1.png") });
    await dump("log");
    expect(errors).toEqual([]);
  }, 120_000);
});
