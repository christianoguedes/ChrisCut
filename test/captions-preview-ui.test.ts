/**
 * Captions in the preview while their composition (the export's own page, in an iframe
 * over the canvas) is not drawing yet: the caption under the playhead shows from the
 * first frame, drawn by the editor's own phrases, with a small mark by it while the
 * animated version loads; the composition takes over when its timeline is live. Covers
 * captions just created, the preview moved into Text mode and back (the iframe loads
 * its page again) and a composition that never starts (a warning mark, never a spinner
 * left on screen). The test itself holds the composition's page before its load (a
 * picture that does not come until released) or takes its timeline away, so nothing
 * here depends on how fast the machine is.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { runFfmpeg } from "../src/core/ffmpeg.js";
import { folderName } from "../src/core/folder-names.js";
import { CACHE_DIR } from "../src/core/proxy.js";
import type { Transcript } from "../src/core/transcript.js";
import { t } from "../src/i18n/index.js";
import type { Project } from "../src/schema/project.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import { UserSettings } from "../src/server/settings.js";
import { closeTextMode, freshDir, openTextMode } from "./helpers.js";

const WORDS = ["Olá", "pessoal,", "hoje", "vamos", "falar", "de", "edição", "de", "vídeo", "com", "legendas", "animadas."];
/** Captions of three words each, every word timed (as a transcription gives them). */
function captions(prefix = ""): Project["subtitles"]["items"] {
  const items: Project["subtitles"]["items"] = [];
  for (let i = 0; i < WORDS.length; i += 3) {
    const words = WORDS.slice(i, i + 3).map((text, j) => ({ text: prefix + text, start: 0.2 + (i + j) * 0.7, end: 0.8 + (i + j) * 0.7 }));
    items.push({ id: `s${i}`, start: words[0].start, end: words[2].end + 0.1, text: words.map((w) => w.text).join(" "), words });
  }
  return items;
}
/** The file's transcript, already in the cache: Text mode opens on its editor, with the preview in its column. */
const transcript: Transcript = {
  assetId: "fala",
  language: "pt",
  duration: 10,
  model: "test",
  createdAt: "2026-01-01T00:00:00Z",
  words: WORDS.map((text, i) => ({ id: i, text, start: 0.2 + i * 0.7, end: 0.8 + i * 0.7, type: "word" as const })),
};
/** A moment with the first caption whole on screen. */
const AT = 2.1;

let dir: string;
let srv: RunningServer;
let browser: Browser;
let page: Page;
const errors: string[] = [];

/**
 * What happens to a composition page that loads from now on: it starts ("serve"), its load
 * waits until `release()` ("hold": a picture in it that the server here does not answer yet),
 * or it ends up without a timeline ("refuse": as when its script breaks).
 */
type Mode = "serve" | "hold" | "refuse";
const setMode = (m: Mode) => page.evaluate((x) => void (window.__captionMode = x), m);
const held: (() => void)[] = [];
async function release(): Promise<void> {
  await setMode("serve");
  for (const go of held.splice(0)) go();
}

declare global {
  interface Window {
    /** Who draws the caption at the playhead: "dom" (the editor's phrases), "frame" (the composition), both or "". */
    __captionOn: () => string;
    __captionMode?: string;
  }
}
const drawnBy = () => page.evaluate(() => window.__captionOn());
const mark = () => page.locator("#overlay > .caption-state:visible");
const project = () => page.evaluate(() => window.chrisCut.store.project) as Promise<Project>;
const applyProject = (p: Project) => page.evaluate((x) => window.chrisCut.store.apply(x), p);

beforeAll(async () => {
  dir = await freshDir("captions-preview-ui");
  const media = path.join(dir, "media");
  await mkdir(media, { recursive: true });
  await runFfmpeg([
    "-f", "lavfi", "-i", "color=c=0x336699:s=180x320:r=30:d=10",
    "-f", "lavfi", "-i", "sine=f=330:d=10:sample_rate=48000",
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
      format: { aspect: "9:16", width: 180, height: 320, fps: 30 },
      assets: [{ id: "fala", type: "video", path: "media/fala.mp4" }],
      tracks: [{ id: "v1" }],
      clips: [{ id: "c1", asset: "fala", track: "v1", start: 0, in: 0, out: 9 }],
      subtitles: { style: { fontSize: 14, animation: "karaoke" } },
    }),
  );
  const settings = await new UserSettings(path.join(dir, "user", "settings.json")).load();
  srv = await startServer({ projectFile: file, port: 0, log: false, settings, renderHyperframes: false, encoderProbe: async () => false });
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1360, height: 900 } });
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("dialog", (d) => void d.accept());
  // The picture a held composition waits for: answered (with nothing) when the test releases it.
  await page.route("**/__held/**", async (route) => {
    await new Promise<void>((r) => held.push(r));
    await route.fulfill({ status: 404, body: "" }).catch(() => {});
  });
  await page.addInitScript(() => {
    // Every captions composition gets a script of the test's, run each time its page loads (again
    // after a move): it holds the load or takes the timeline away, as the mode says at that moment.
    const inPage = () => {
      const mode = (window.parent as Window).__captionMode;
      if (mode === "refuse") Object.defineProperty(window, "__timelines", { get: () => new Proxy({}, { get: () => undefined, set: () => true }), set: () => {} });
      if (mode === "hold")
        document.addEventListener("DOMContentLoaded", () => {
          const img = document.createElement("img");
          img.src = `/__held/${Math.random()}`;
          img.style.display = "none";
          document.body.appendChild(img);
        });
    };
    const srcdoc = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, "srcdoc")!;
    Object.defineProperty(HTMLIFrameElement.prototype, "srcdoc", {
      ...srcdoc,
      set(this: HTMLIFrameElement, html: string) {
        const hook = `<script>(${inPage.toString()})()</` + "script>";
        srcdoc.set!.call(this, this.classList.contains("captions-frame") ? html.replace(/<head[^>]*>/i, (m) => m + hook) : html);
      },
    });
    localStorage.setItem("chrisCut.chatOpen", "0");
    window.__captionOn = () => {
      const box = document.querySelector<HTMLElement>(".subtitle-layer");
      if (!box) return "";
      const visible = (w: HTMLElement) => {
        const r = w.getBoundingClientRect();
        let o = 1;
        for (let n: HTMLElement | null = w; n; n = n.parentElement) {
          const cs = (n.ownerDocument.defaultView ?? window).getComputedStyle(n);
          if (cs.visibility === "hidden" || cs.display === "none") return false;
          o *= Number(cs.opacity);
        }
        return r.width > 0 && o > 0.5;
      };
      const dom = [...box.querySelectorAll<HTMLElement>(".w")].some(visible);
      const frame = [...box.querySelectorAll<HTMLIFrameElement>("iframe.captions-frame")].some(
        (f) => getComputedStyle(f).visibility !== "hidden" && [...(f.contentDocument?.querySelectorAll<HTMLElement>(".w") ?? [])].some(visible),
      );
      return `${dom ? "dom" : ""}${frame ? "frame" : ""}`;
    };
  });
  await page.goto(srv.url);
  await page.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 90_000 });
  await page.waitForFunction(() => document.getElementById("save")!.classList.contains("saved"), null, { timeout: 60_000 });
}, 180_000);

afterAll(async () => {
  for (const go of held.splice(0)) go();
  await browser?.close();
  await srv?.close();
});

describe("captions in the preview while their composition loads", () => {
  it("captions just created show under the playhead at once, with a mark until the composition draws them", async () => {
    await page.evaluate((at) => window.chrisCut.seek(at), AT);
    await setMode("hold");
    const p = await project();
    expect(await applyProject({ ...p, subtitles: { ...p.subtitles, items: captions() } })).toBe(true);
    // The composition cannot start (its page is still loading): the editor's own phrases draw the caption.
    await expect.poll(drawnBy).toBe("dom");
    await expect.poll(() => held.length).toBeGreaterThan(0);
    // It lasts: the mark by the caption says the animated version is coming (the sentence is its tooltip).
    await expect.poll(() => mark().count()).toBe(1);
    expect(await mark().getAttribute("data-state")).toBe("working");
    expect(await mark().getAttribute("data-tip")).toBe(t("engine.captionsLoading"));
    expect(await drawnBy()).toBe("dom");
    if (process.env.TEXT_SHOTS) await page.locator("#viewport").screenshot({ path: path.join(process.env.TEXT_SHOTS, "caption-loading.png") });
    // The mark sits by the caption, inside the preview.
    const m = (await mark().boundingBox())!;
    const v = (await page.locator("#overlay").boundingBox())!;
    expect(m.x).toBeGreaterThanOrEqual(v.x);
    expect(m.x + m.width).toBeLessThanOrEqual(v.x + v.width + 1);
    expect(m.y).toBeGreaterThan(v.y + v.height / 2);
    // Its page finishes loading: the composition takes over and the mark goes.
    await release();
    await expect.poll(drawnBy).toBe("frame");
    await expect.poll(() => page.locator("#overlay > .caption-state").count()).toBe(0);
    expect(errors).toEqual([]);
  });

  it("the preview moved into Text mode and back keeps the caption on screen while the composition loads again", async () => {
    for (const move of [openTextMode, closeTextMode]) {
      await setMode("hold");
      await move(page);
      // The preview is in the other mode's layout now.
      await expect.poll(() => page.evaluate(() => !!document.querySelector(".subtitle-layer")?.closest("#textMode"))).toBe(move === openTextMode);
      await page.evaluate((at) => window.chrisCut.seek(at), AT);
      // The iframe moved with the preview loads its page from the start: the phrases show meanwhile.
      await expect.poll(() => held.length).toBeGreaterThan(0);
      await expect.poll(drawnBy).toBe("dom");
      await expect.poll(() => mark().count()).toBe(1);
      expect(await mark().getAttribute("data-state")).toBe("working");
      await release();
      await expect.poll(drawnBy).toBe("frame");
      await expect.poll(() => page.locator("#overlay > .caption-state").count()).toBe(0);
    }
    expect(errors).toEqual([]);
  });

  it("a composition that never starts leaves the caption drawn and a warning mark (no spinner left on screen)", async () => {
    await setMode("refuse");
    const p = await project();
    expect(await applyProject({ ...p, subtitles: { ...p.subtitles, items: captions("x") } })).toBe(true);
    await expect.poll(() => mark().getAttribute("data-state").catch(() => null)).toBe("error");
    expect(await mark().getAttribute("data-tip")).toBe(t("engine.captionsFailed"));
    expect(await page.locator("#overlay > .caption-state").count()).toBe(1);
    expect(await drawnBy()).toBe("dom");
    // The next version loads fine: the composition draws and the mark goes.
    await setMode("serve");
    const q = await project();
    expect(await applyProject({ ...q, subtitles: { ...q.subtitles, items: captions("y") } })).toBe(true);
    await expect.poll(drawnBy).toBe("frame");
    await expect.poll(() => page.locator("#overlay > .caption-state").count()).toBe(0);
    expect(errors).toEqual([]);
  });
});
