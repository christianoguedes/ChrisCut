/**
 * "Remove background" (`clip.cutout`): the REAL MODNet model (shipped in
 * assets/models/modnet) finds people in a clip; everything else becomes
 * transparent. The test video has nobody in it (a flat color), so the whole
 * clip disappears and the track below shows through, in the render and in
 * the preview. The way the mask is applied (size, timing) is checked with a
 * hand-made mask (left half kept, right half removed). A photo (16-bit, odd
 * size) gets one PNG at its own size and depth with its pixels untouched.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { ffmpegPath, runFfmpeg } from "../src/core/ffmpeg.js";
import { modelSize } from "../src/core/cutout.js";
import { readFile } from "node:fs/promises";
import { loadProject } from "../src/core/project-io.js";
import { probe } from "../src/core/probe.js";
import { resolveTimeline } from "../src/core/timeline.js";
import { t } from "../src/i18n/index.js";
import { buildRenderPlan } from "../src/render/plan.js";
import { render } from "../src/render/render.js";
import { parseProject } from "../src/schema/project.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import type { CutoutStatus, JobSummary, ProjectSnapshot } from "../src/server/types.js";
import { comparePreview } from "./compare.js";
import { freshDir, inspTab, near, pixelAt } from "./helpers.js";

const BLUE = [0x20, 0x50, 0xc0];
const RED = [0xd0, 0x20, 0x20];

let dir: string;
let projFile: string;
let srv: RunningServer;
let browser: Browser | undefined;
let page: Page;
const errors: string[] = [];

const api = async <T,>(method: string, url: string, body?: unknown): Promise<{ status: number; json: T }> => {
  const r = await fetch(srv.url + url, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  return { status: r.status, json: (text ? JSON.parse(text) : undefined) as T };
};
const snap = async () => (await api<ProjectSnapshot>("GET", "/api/project")).json;

async function setCutout(on: boolean, id = "top"): Promise<void> {
  const p = structuredClone((await snap()).project);
  const c = p.clips.find((x) => x.id === id)!;
  if (on) c.cutout = {};
  else delete c.cutout;
  expect((await api("PUT", "/api/project", p)).status).toBe(200);
}

async function cutoutState(until: (v: CutoutStatus | undefined) => boolean, id = "top"): Promise<CutoutStatus | undefined> {
  for (let i = 0; i < 1200; i++) {
    const v = (await snap()).cutout?.[id];
    if (until(v)) return v;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`cutout state did not settle: ${JSON.stringify((await snap()).cutout)}`);
}

async function renderNow(name: string): Promise<string> {
  const out = path.join(dir, "out", `${name}.mp4`);
  const r = await api<JobSummary>("POST", "/api/render", { output: out });
  for (let i = 0; i < 2400; i++) {
    const j = (await api<JobSummary>("GET", `/api/jobs/${r.json.id}`)).json;
    if (j.status === "done" || j.status === "error" || j.status === "canceled") {
      expect(j.error ?? "").toBe("");
      expect(j.status).toBe("done");
      return out;
    }
    await new Promise((res) => setTimeout(res, 50));
  }
  throw new Error("render did not finish");
}

beforeAll(async () => {
  dir = await freshDir("cutout");
  const media = path.join(dir, "proj", "media");
  await mkdir(media, { recursive: true });
  await mkdir(path.join(dir, "out"), { recursive: true });
  await runFfmpeg(["-f", "lavfi", "-i", "color=c=0x2050c0:s=320x180:r=30:d=4", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", path.join(media, "plano.mp4")]);
  await runFfmpeg(["-f", "lavfi", "-i", "color=c=0xd02020:s=320x180:r=30:d=4", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", path.join(media, "fundo.mp4")]);
  // A 16-bit photo at an odd size (not a multiple of the model's 32): a gradient, so a lossy copy would show.
  await runFfmpeg(["-f", "lavfi", "-i", "gradients=s=333x187:c0=0x20c050:c1=0x3070e0:nb_colors=2:seed=7,format=rgb48be", "-frames:v", "1", "-pix_fmt", "rgb48be", path.join(media, "foto.png")]);
  projFile = path.join(dir, "proj", "recorte.chris");
  await writeFile(
    projFile,
    JSON.stringify({
      format: { aspect: "16:9", width: 320, height: 180, fps: 30 },
      assets: [
        { id: "plano", type: "video", path: "media/plano.mp4" },
        { id: "fundo", type: "video", path: "media/fundo.mp4" },
        { id: "foto", type: "image", path: "media/foto.png" },
      ],
      tracks: [{ id: "v1" }, { id: "v2" }],
      clips: [
        { id: "bg", asset: "fundo", track: "v1", start: 0, in: 0, out: 3 },
        { id: "top", asset: "plano", track: "v2", start: 0, in: 0.5, out: 3.5 },
        { id: "photo", asset: "foto", track: "v2", start: 3, duration: 1 },
      ],
    }),
  );
  srv = await startServer({ projectFile: projFile, port: 0, log: false, renderHyperframes: false, encoderProbe: async () => false });
});

afterAll(async () => {
  await browser?.close();
  await srv?.close();
});

describe("remove background", () => {
  it("the model works at a short side of at most 384, in multiples of 32", () => {
    expect(modelSize(1920, 1080)).toEqual({ width: 672, height: 384 });
    expect(modelSize(1080, 1920)).toEqual({ width: 384, height: 672 });
    expect(modelSize(320, 180)).toEqual({ width: 352, height: 192 });
  });

  it("only video and image clips can remove their background", () => {
    expect(() =>
      parseProject({ assets: [{ id: "i", type: "image", path: "a.png" }], tracks: [{ id: "v1" }], clips: [{ id: "c", asset: "i", track: "v1", start: 0, duration: 1, cutout: {} }] }),
    ).not.toThrow();
    expect(() =>
      parseProject({ assets: [{ id: "s", type: "audio", path: "a.wav" }], tracks: [{ id: "a1" }], clips: [{ id: "c", asset: "s", track: "a1", start: 0, duration: 1, cutout: {} }] }),
    ).toThrow(/only video and image clips/);
  });

  it("the render plan uses the cut-out PNG as a photo's picture (the backdrop keeps the photo)", () => {
    const p = parseProject({
      format: { aspect: "16:9", width: 320, height: 180, fps: 30 },
      assets: [{ id: "i", type: "image", path: "i.png" }],
      tracks: [{ id: "v1" }],
      clips: [{ id: "c", asset: "i", track: "v1", start: 0, duration: 2, cutout: {}, backdrop: { blur: 0.5 } }],
    });
    const tl = resolveTimeline(p, new Map([["i", { kind: "image", width: 640, height: 360, duration: 0, fps: 0, hasAudio: false } as never]]));
    const plan = buildRenderPlan(p, tl, { output: "o.mp4", inputFor: () => "i.png", cutoutImage: () => "cut.png" });
    expect(plan.args).toContain("cut.png");
    expect(plan.args).toContain("i.png");
    expect(buildRenderPlan(p, tl, { output: "o.mp4", inputFor: () => "i.png" }).args).not.toContain("cut.png");
  });

  it("the render plan merges the mask into the clip's picture", () => {
    const p = parseProject({
      format: { aspect: "16:9", width: 320, height: 180, fps: 30 },
      assets: [{ id: "a", type: "video", path: "a.mp4" }],
      tracks: [{ id: "v1" }],
      clips: [{ id: "c", asset: "a", track: "v1", start: 0, duration: 2, cutout: {} }],
    });
    const tl = resolveTimeline(p, new Map([["a", { kind: "video", width: 1920, height: 1080, duration: 4, fps: 30, hasAudio: false } as never]]));
    const plan = buildRenderPlan(p, tl, { output: "o.mp4", inputFor: () => "a.mp4", cutoutInput: () => ({ file: "m.mkv", start: 0, width: 1920, height: 1080 }) });
    expect(plan.args).toContain("m.mkv");
    expect(plan.filterGraph).toContain("format=gray[mm0]");
    expect(plan.filterGraph).toContain("alphamerge");
    expect(buildRenderPlan(p, tl, { output: "o.mp4", inputFor: () => "a.mp4" }).filterGraph).not.toContain("alphamerge");
  });

  it("the mask lines up with the picture: a hand-made mask keeps the left half", async () => {
    const mask = path.join(dir, "half.mkv");
    // Mask files are at the model's size (smaller than the picture) and start at the range's start.
    await runFfmpeg(["-f", "lavfi", "-i", "color=c=black:s=160x80:r=30:d=5", "-vf", "drawbox=x=0:y=0:w=80:h=80:c=white:t=fill,format=gray", "-c:v", "ffv1", mask]);
    const lp = await loadProject(projFile);
    const out = path.join(dir, "out", "half.mp4");
    await render(lp, { output: out, cutoutFile: async () => ({ matte: mask, preview: mask, start: 0, end: 5 }) as never });
    // The hand-made mask only applies to a clip that asks for it.
    expect(near(await pixelAt(out, 1, 80, 90), BLUE)).toBe(true);
    lp.project.clips.find((c) => c.id === "top")!.cutout = {};
    await render(lp, { output: out, cutoutFile: async () => ({ matte: mask, preview: mask, start: 0, end: 5 }) as never });
    expect(near(await pixelAt(out, 1, 60, 90), BLUE)).toBe(true);
    expect(near(await pixelAt(out, 1, 260, 90), RED)).toBe(true);
  });

  it("the real model: nobody in the picture, so the track below shows; the preview copy has transparency", async () => {
    expect((await snap()).cutout).toBeUndefined();
    expect(near(await pixelAt(await renderNow("plain"), 1, 160, 90), BLUE)).toBe(true);

    await setCutout(true);
    const st = await cutoutState((x) => x?.state === "ready" || x?.state === "error");
    expect(st).toMatchObject({ state: "ready", start: 0 });
    const url = (st as { url: string }).url;
    const r = await fetch(srv.url + url);
    expect(r.status).toBe(200);
    const webm = path.join(dir, "preview.webm");
    await writeFile(webm, Buffer.from(await r.arrayBuffer()));
    expect(execFileSync(ffmpegPath().replace(/ffmpeg(\.exe)?$/, "ffprobe$1"), ["-v", "error", "-show_entries", "stream_tags=alpha_mode", "-of", "csv=p=0", webm]).toString().trim()).toBe("1");
    expect((await fetch(srv.url + "/cutout/..%2Frecorte.chris")).status).toBe(404);
    expect((await probe(webm)).width).toBe(320);

    const out = await renderNow("cut");
    expect(near(await pixelAt(out, 1, 160, 90), RED)).toBe(true);
    expect(near(await pixelAt(out, 2.5, 40, 40), RED)).toBe(true);
  });

  it("the editor: the inspector shows it ready and the preview matches the render", async () => {
    browser = await chromium.launch();
    page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.on("pageerror", (e) => errors.push(e.message));
    await page.addInitScript(() => localStorage.setItem("chrisCut.chatOpen", "0"));
    await page.goto(srv.url);
    await page.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 90_000 });
    await page.evaluate(() => window.chrisCut.store.select({ kind: "clip", id: "top" }));
    await inspTab(page, "effects");
    const insp = page.locator("#inspector");
    expect(await insp.locator('[data-act="cutout-toggle"]').isChecked()).toBe(true);
    await expect.poll(() => insp.locator(".cutout-state").getAttribute("data-state")).toBe("ready");
    expect(await insp.locator(".cutout-state").getAttribute("data-tip")).toBe(t("cutout.ready"));
    // The transparent copy plays instead of the proxy.
    await expect.poll(() => page.evaluate(() => [...document.querySelectorAll("video")].some((v) => v.src.includes("/cutout/")))).toBe(true);
    const out = path.join(dir, "out", "cut.mp4");
    const cmp = await comparePreview(page, out, 1, path.join(dir, "cut-preview.png"));
    expect(cmp.mean).toBeLessThan(12);
  });

  it("with the blurred backdrop, the backdrop is the whole picture (as in the render)", async () => {
    await page.evaluate(() => {
      const st = window.chrisCut.store;
      const p = structuredClone(st.project);
      p.clips.find((c) => c.id === "top")!.backdrop = { blur: 0.5 };
      st.apply(p);
    });
    await expect.poll(async () => (await snap()).project.clips.find((c) => c.id === "top")!.backdrop).toEqual({ blur: 0.5 });
    const out = await renderNow("backdrop");
    expect(near(await pixelAt(out, 1, 160, 90), BLUE)).toBe(true);
    const cmp = await comparePreview(page, out, 1, path.join(dir, "backdrop-preview.png"));
    expect(cmp.mean).toBeLessThan(12);
  });

  it("off: the clip shows again (the files stay in the cache, for undo)", async () => {
    await page.locator('#inspector [data-act="cutout-toggle"]').uncheck();
    await expect.poll(async () => (await snap()).project.clips.find((c) => c.id === "top")!.cutout).toBeUndefined();
    expect((await snap()).cutout).toBeUndefined();
    expect(await page.locator("#inspector .cutout-state").count()).toBe(0);
    await expect.poll(() => page.evaluate(() => [...document.querySelectorAll("video")].some((v) => v.src.includes("/cutout/")))).toBe(false);
    expect(errors).toEqual([]);
  });

  it("a missing model is a clear error on the clip, kept until a retry", async () => {
    // Nothing in the cache: the model has to run.
    await rm(path.join(dir, "proj", ".chris-cache", "cutout"), { recursive: true, force: true });
    process.env.CHRIS_MODNET = path.join(dir, "no-such-model.onnx");
    try {
      const p = structuredClone((await snap()).project);
      p.clips.find((c) => c.id === "top")!.in = 0;
      p.clips.find((c) => c.id === "top")!.out = 1;
      p.clips.find((c) => c.id === "top")!.cutout = {};
      await api("PUT", "/api/project", p);
      const st = await cutoutState((x) => x?.state === "error");
      expect(st).toEqual({ state: "error", error: t("cutout.noModel") });
      await api("PUT", "/api/project", (await snap()).project);
      expect((await snap()).cutout?.top?.state).toBe("error");
    } finally {
      delete process.env.CHRIS_MODNET;
    }
    expect((await api("POST", "/api/cutout/top/retry")).status).toBe(200);
    expect(await cutoutState((x) => x?.state === "ready")).toMatchObject({ state: "ready" });
    expect((await api("POST", "/api/cutout/nope/retry")).status).toBe(404);
    const files = await readdir(path.join(dir, "proj", ".chris-cache", "cutout"));
    expect(files.filter((n) => n.endsWith(".mkv"))).toHaveLength(1);
    expect(files.filter((n) => n.startsWith("work-"))).toEqual([]);
  });

  it("a photo: one PNG at the photo's size and depth, its pixels untouched, the mask as alpha", async () => {
    await setCutout(true, "photo");
    const st = await cutoutState((x) => x?.state === "ready" || x?.state === "error", "photo");
    expect(st).toMatchObject({ state: "ready", start: 0 });
    const url = (st as { url: string }).url;
    expect(url).toMatch(/^\/cutout\/[0-9a-f]+\.png$/);
    const r = await fetch(srv.url + url);
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toBe("image/png");
    const png = path.join(dir, "foto-cut.png");
    await writeFile(png, Buffer.from(await r.arrayBuffer()));
    const ffprobe = ffmpegPath().replace(/ffmpeg(\.exe)?$/, "ffprobe$1");
    expect(execFileSync(ffprobe, ["-v", "error", "-show_entries", "stream=width,height,pix_fmt", "-of", "csv=p=0", png]).toString().trim()).toBe("333,187,rgba64be");
    // The colors are the photo's, bit for bit (16-bit), only the alpha is new.
    const raw = (f: string, vf: string) => execFileSync(ffmpegPath(), ["-v", "error", "-i", f, "-vf", vf, "-f", "rawvideo", "-"], { maxBuffer: 64 << 20 });
    const src = raw(path.join(dir, "proj", "media", "foto.png"), "format=rgb48le");
    const cut = raw(png, "format=rgb48le");
    expect(cut.equals(src)).toBe(true);
    // Nobody in the photo: (almost) everything is transparent.
    const alpha = raw(png, "alphaextract,format=gray");
    expect(alpha.reduce((a, b) => a + b, 0) / alpha.length).toBeLessThan(20);

    // The render shows the cut-out: the photo is gone, the black canvas shows.
    const out = await renderNow("photo");
    const px = await pixelAt(out, 3.5, 160, 90);
    expect(Math.max(...px)).toBeLessThan(40);
    // Nothing else in the cache: the video's mask and the PNG.
    const files = await readdir(path.join(dir, "proj", ".chris-cache", "cutout"));
    expect(files.filter((n) => n.endsWith(".png"))).toEqual([path.basename(url)]);
    expect((await readFile(path.join(dir, "proj", ".chris-cache", "cutout", path.basename(url)))).equals(await readFile(png))).toBe(true);
  });

  it("a photo in the editor: the preview draws the cut-out (as the render) and the inspector saves the PNG", async () => {
    await page.evaluate(() => window.chrisCut.store.select({ kind: "clip", id: "photo" }));
    await inspTab(page, "effects");
    const insp = page.locator("#inspector");
    await expect.poll(() => insp.locator(".cutout-state").getAttribute("data-state")).toBe("ready");
    const save = insp.locator('[data-act="cutout-save"]');
    expect(await save.getAttribute("data-tip")).toBe(t("cutout.savePng"));
    expect(await save.getAttribute("download")).toBe(t("cutout.pngName", { name: "foto" }));
    const href = (await save.getAttribute("href"))!;
    expect(href).toMatch(/\/cutout\/[0-9a-f]+\.png$/);
    const [dl] = await Promise.all([page.waitForEvent("download"), save.click()]);
    expect(dl.suggestedFilename()).toBe(t("cutout.pngName", { name: "foto" }));
    const cmp = await comparePreview(page, path.join(dir, "out", "photo.mp4"), 3.5, path.join(dir, "photo-preview.png"));
    expect(cmp.mean).toBeLessThan(12);
    expect(errors).toEqual([]);
  });
});
