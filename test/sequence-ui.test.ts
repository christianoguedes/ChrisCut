/**
 * Sequence editor (docs/PLAN-SEQUENCES.md): a HyperFrames animation opened
 * from the timeline like a nested sequence in Premiere, driven like a person
 * would in headless Chrome. Every edit must end up in the animation's HTML,
 * be one step of the project's undo history and show in the live preview.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { makeSample } from "../examples/make-sample.js";
import { ffmpegPath, run } from "../src/core/ffmpeg.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import type { Project } from "../src/schema/project.js";
import { TARJA } from "./fixtures/hf-sequences.js";
import { boxOf, freshDir, openSequence } from "./helpers.js";
import { t } from "../src/i18n/index.js";

const require = createRequire(import.meta.url);
let srv: RunningServer;
let browser: Browser;
let page: Page;
let dir: string;
let file: string;
let html: string;
const errors: string[] = [];

const readHtml = () => readFile(html, "utf8");
/** Polls with room for a loaded machine (the default gives up after 1 s). */
const poll = <T>(fn: () => T | Promise<T>) => expect.poll(fn, { timeout: 10_000 });
const projectFile = async (): Promise<Project> => JSON.parse(await readFile(file, "utf8"));
const seqState = () => page.evaluate(() => window.chrisCut.sequence.state);
/** Value GSAP has in the live preview for a property of an element. */
const liveValue = (selector: string, prop: string) =>
  page.evaluate(
    ([s, p]) => {
      const w = document.querySelector<HTMLIFrameElement>(".live-comp")!.contentWindow as unknown as { gsap: { getProperty(el: Element, p: string): unknown }; document: Document };
      return Number.parseFloat(String(w.gsap.getProperty(w.document.querySelector(s)!, p)));
    },
    [selector, prop] as const,
  );
const box = (selector: string) => boxOf(page, selector);
async function drag(from: { x: number; y: number }, to: { x: number; y: number }, steps = 8) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  for (let i = 1; i <= steps; i++) await page.mouse.move(from.x + ((to.x - from.x) * i) / steps, from.y + ((to.y - from.y) * i) / steps);
  await page.mouse.up();
}
/** Opens the sequence of a clip with a double click on it in the main timeline. */
async function openByDoubleClick(clipId: string) {
  await openSequence(page, clipId);
  // The live page is up (HyperFrames runtime started).
  await page.waitForFunction(() => !!(document.querySelector<HTMLIFrameElement>(".live-comp")?.contentWindow as unknown as { __player?: unknown })?.__player);
}
/** Waits until the sequence has no edit in flight and the file has this hash. */
const settled = () => page.waitForFunction(() => window.chrisCut.sequence.state.hash !== "" && !(window.chrisCut.sequence as unknown as { busy: number }).busy);

beforeAll(async () => {
  dir = await freshDir("sequence-ui");
  file = await makeSample(dir, { long: false });
  const anim = path.join(dir, "animacoes", "tarja");
  await mkdir(anim, { recursive: true });
  await copyFile(require.resolve("gsap/dist/gsap.min.js"), path.join(anim, "gsap.min.js"));
  html = path.join(anim, "index.html");
  await writeFile(html, TARJA);
  await run(ffmpegPath(), ["-v", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=880:duration=1.2", path.join(anim, "whoosh.mp3")]);
  const p = await projectFile();
  p.assets.push({ id: "tarja", type: "hyperframes", path: "animacoes/tarja/index.html", name: "tarja" });
  p.tracks.push({ id: "v4", name: "Tarja", hidden: false, muted: false, locked: false });
  // The same animation in two places: the first clip skips its first 0.2 s.
  p.clips.push({ id: "hf1", asset: "tarja", track: "v4", start: 0, in: 0.2, out: 3.2 } as Project["clips"][number]);
  p.clips.push({ id: "hf2", asset: "tarja", track: "v4", start: 3.3, in: 0, out: 0.7 } as Project["clips"][number]);
  await writeFile(file, JSON.stringify(p, null, 2));
  // No background render of the animation: the sequence is live (and renders would make other test files wait).
  srv = await startServer({ projectFile: file, port: 0, log: false, renderHyperframes: false });
  browser = await chromium.launch({ args: ["--enable-blink-features=CanvasDrawElement", "--autoplay-policy=no-user-gesture-required"] });
  page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("dialog", (d) => void d.accept());
  await page.addInitScript(() => localStorage.setItem("chrisCut.chatOpen", "0"));
  await page.goto(srv.url);
  await page.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 90_000 });
  await page.waitForSelector('[data-clip="hf1"]');
  await page.waitForTimeout(300);
});

afterAll(async () => {
  await browser?.close();
  await srv?.close();
});

beforeEach(async () => {
  // Back to the project with the original animation.
  await page.evaluate(() => window.chrisCut.sequence.close());
  if ((await readHtml()) !== TARJA) await writeFile(html, TARJA);
});

describe("sequence editor", () => {
  it("double click on an animation opens it as a sequence: lanes, elements (with the sound), tweens, locks, trimmed part", async () => {
    await openByDoubleClick("hf1");
    expect(await seqState()).toMatchObject({ assetId: "tarja", clipId: "hf1" });
    // Project › sequence as chips, like the project's name next to the logo: the project's name (click: back), then the animation.
    await poll(() => page.locator(".seq-crumbs").textContent()).toMatch(/Exemplo\s*›\s*tarja/);
    expect(await page.locator(".seq-crumbs .seq-name").getAttribute("aria-current")).toBe("page");
    expect(await page.locator(".seq-crumbs .seq-crumb").getAttribute("data-tip")).toBe(t("sequence.back"));
    // One lane per data-track-index (3 = the sound, highest first), then the elements without timing of their own.
    const lanes = await page.locator(".tl.seq [data-lane]").evaluateAll((ls) => ls.map((l) => (l as HTMLElement).dataset.lane));
    expect(lanes).toEqual(["3", "2", "1", "0", "inner"]);
    expect(await page.locator('[data-lane="3"] .seq-el.seq-audio[data-el="whoosh"]').count()).toBe(1);
    expect(await page.locator('[data-lane="1"] .seq-el[data-el="nome"]').count()).toBe(1);
    // The waveform of the <audio> arrives from the server.
    await page.waitForSelector('[data-el="whoosh"] .tl-wave', { timeout: 15000 });
    // Tweens with keyframe diamonds; the loop exit is read-only with the lock tip.
    expect(await page.locator('[data-el="cargo"] ~ .seq-tween .seq-kf').count()).toBeGreaterThanOrEqual(2);
    const ro = page.locator('[data-lane="1"] .seq-tween.ro').first();
    expect(await ro.getAttribute("title")).toContain(t("sequence.lockTip"));
    // The clip uses the animation from 0.2 s: the part before is shaded.
    expect(await page.locator(".seq-trimmed.before").count()).toBe(1);
    // The project timeline is hidden; the live preview replaces the main one.
    expect(await page.locator(".timeline > .tl:not(.seq)").isVisible()).toBe(false);
    expect(await page.locator(".live-comp").isVisible()).toBe(true);
    // Esc goes back to the project.
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => !window.chrisCut.sequence.isOpen);
    expect(await page.locator(".timeline > .tl:not(.seq)").isVisible()).toBe(true);
  });

  it("the clip menu opens the sequence too; seeking moves the live page", async () => {
    const b = await box('[data-clip="hf1"]');
    await page.mouse.click(b.x + 12, b.y + b.height / 2, { button: "right" });
    await page.locator(".ctx-item", { hasText: t("timeline.openSeq") }).click();
    await page.waitForFunction(() => window.chrisCut.sequence.isOpen);
    await page.waitForFunction(() => !!(document.querySelector<HTMLIFrameElement>(".live-comp")?.contentWindow as unknown as { __player?: unknown })?.__player);
    await page.evaluate(() => window.chrisCut.sequence.seek(0.55));
    // #nome rises from y 40 (0.3 → 0.8 s, power2.out): halfway it is between 0 and 40.
    const y = await liveValue("#nome", "y");
    expect(y).toBeGreaterThan(0);
    expect(y).toBeLessThan(40);
    await page.evaluate(() => window.chrisCut.sequence.seek(2));
    expect(await liveValue("#nome", "y")).toBeCloseTo(0, 3);
  });

  it("the sequence plays the composition's sounds on its own clock (iframe muted); edits are heard at once; closing stops them", async () => {
    // The main preview has the same whoosh (clip hf1, at timeline 0.4 s = composition 0.6 s): it must not play twice.
    await page.evaluate(() => window.chrisCut.seek(0.4));
    await openByDoubleClick("hf1");
    const sound = 'audio[data-sound^="tarja#"]';
    const el = () =>
      page.evaluate((sel) => {
        const a = [...document.querySelectorAll<HTMLAudioElement>(sel)];
        return a.map((x) => ({ key: x.dataset.sound, src: x.getAttribute("src"), t: x.currentTime, paused: x.paused, volume: x.volume }));
      }, sound);
    // Composition 0.7 s (the clip starts at 0.2 s, but the sequence clock is the composition's): 0.7 s into whoosh.mp3.
    await page.evaluate(() => window.chrisCut.sequence.seek(0.7));
    await poll(async () => (await el()).length).toBe(1);
    const [a] = await el();
    expect(a.key).toBe("tarja#0");
    expect(a.src).toBe("/hf/tarja/whoosh.mp3");
    expect(a.paused).toBe(true);
    expect(a.volume).toBeCloseTo(0.8, 3);
    await poll(async () => (await el())[0].t).toBeCloseTo(0.7, 1);
    // Only the sequence's elements: the main preview's sound pool is released while it is open.
    expect(await page.locator('audio[data-sound^="hf1#"], audio[data-sound^="hf2#"]').count()).toBe(0);
    // The live page stays muted.
    expect(
      await page.evaluate(() =>
        [...(document.querySelector<HTMLIFrameElement>(".live-comp")!.contentDocument!.querySelectorAll("audio"))].every((m) => m.muted),
      ),
    ).toBe(true);
    // Playing: it plays from there.
    await page.evaluate(() => window.chrisCut.sequence.seek(0.2));
    await page.evaluate(() => window.chrisCut.sequence.play());
    await poll(async () => (await el())[0]?.paused).toBe(false);
    await poll(async () => (await el())[0]?.t ?? 0).toBeGreaterThan(0.3);
    await page.evaluate(() => window.chrisCut.sequence.stopPlayback());
    await poll(async () => (await el())[0]?.paused).toBe(true);
    // A volume edit (media op): the element follows as soon as the model changes.
    await page.evaluate(() => window.chrisCut.sequence.seek(0.7));
    await page.evaluate(() => window.chrisCut.sequence.run([{ op: "media", element: "whoosh", volume: 0.4 }], "Volume"));
    await poll(readHtml).toContain('data-volume="0.4"');
    await poll(async () => (await el())[0]?.volume ?? -1).toBeCloseTo(0.4, 3);
    // Moved later (timing op): at 0.7 s it is 0.2 s into the file.
    await settled();
    await page.evaluate(() => window.chrisCut.sequence.run([{ op: "timing", element: "whoosh", start: 0.5 }], "Mover"));
    await poll(async () => (await el())[0]?.t ?? -1).toBeCloseTo(0.2, 1);
    await settled();
    // Closing stops and removes it.
    await page.evaluate(() => window.chrisCut.sequence.close());
    expect(await page.locator(sound).count()).toBe(0);
    // Back in the project, the main preview's sounds come back.
    await poll(() => page.locator('audio[data-sound^="hf1#"]').count()).toBe(1);
  });

  it("Play pressed while the page is still loading plays once it is ready", async () => {
    await openByDoubleClick("hf1");
    await page.evaluate(() => {
      const s = window.chrisCut.sequence as unknown as { live: { load(url: string, html: string, time: number): Promise<void> }; liveUrl(): string; cur: { text: string }; play(): void };
      void s.live.load(s.liveUrl(), s.cur.text, 0);
      s.play();
    });
    await page.waitForFunction(() => window.chrisCut.sequence.state.time > 0.3, null, { timeout: 15000 });
    await page.evaluate(() => window.chrisCut.sequence.stopPlayback());
    // Stopped where it was, put on the nearest frame.
    expect(await page.evaluate(() => window.chrisCut.sequence.state.time)).toBeGreaterThanOrEqual(0.3);
  });

  it("dragging an element changes data-start in the file; Ctrl+Z restores the file", async () => {
    await openByDoubleClick("hf1");
    // The <audio> (0–1.2 s) half a second later.
    const b = await box('.seq-el[data-el="whoosh"]');
    const pps = b.width / 1.2;
    const at = { x: b.x + b.width * 0.5, y: b.y + b.height / 2 };
    await drag(at, { x: at.x + pps * 0.5, y: at.y });
    await poll(readHtml).toContain('<audio id="whoosh" src="whoosh.mp3" data-start="0.5" data-duration="1.2" data-track-index="3"');
    await settled();
    await page.keyboard.press("Control+z");
    await poll(readHtml).toBe(TARJA);
    await settled();
    await page.keyboard.press("Control+y");
    await poll(readHtml).toContain('id="whoosh" src="whoosh.mp3" data-start="0.5"');
    await settled();
    await page.keyboard.press("Control+z");
    await poll(readHtml).toBe(TARJA);
  });

  it("an edit the HTML cannot take shows the Portuguese reason and leaves the file alone", async () => {
    await openByDoubleClick("hf1");
    // #cargo's exit is generated in a loop: moving it would leave that animation behind.
    const b = await box('.seq-el[data-el="cargo"]');
    const pps = b.width / 4.2;
    const at = { x: b.x + b.width * 0.3, y: b.y + b.height / 2 };
    await drag(at, { x: at.x + pps * 0.5, y: at.y });
    await poll(() => page.locator("#message").textContent()).toContain("read-only");
    expect(await readHtml()).toBe(TARJA);
    // The block goes back to where the file says.
    await poll(async () => Math.round((await box('.seq-el[data-el="cargo"]')).x)).toBe(Math.round(b.x));
  });

  it("dragging an element to another lane changes data-track-index", async () => {
    await openByDoubleClick("hf1");
    const b = await box('.seq-el[data-el="cargo"]');
    const lane0 = await box('[data-lane="0"]');
    await drag({ x: b.x + b.width * 0.3, y: b.y + b.height / 2 }, { x: b.x + b.width * 0.3, y: lane0.y + 12 });
    await poll(readHtml).toContain('id="cargo" class="clip" data-start="0.5" data-duration="4.2" data-track-index="0"');
    await settled();
    await page.keyboard.press("Control+z");
    await poll(readHtml).toBe(TARJA);
  });

  it("the inspector X writes the HTML; dragging it updates the live page before the file (PoC 3); undo restores", async () => {
    await openByDoubleClick("hf1");
    await page.evaluate(() => window.chrisCut.sequence.seek(1));
    await page.locator('.seq-el[data-el="nome"]').click({ position: { x: 30, y: 8 } });
    const x = page.locator('.seq-insp [data-prop="xy"] .sc-in').first();
    await x.waitFor();
    // The chat hears of the open sequence: engine, file, playhead and the selected element.
    const ctx = await page.evaluate(() => window.chrisCut.sequence.chatContext);
    expect(ctx).toMatchObject({ clipId: "hf1", assetId: "tarja", engine: "hyperframes", frame: Math.round(ctx!.time * ctx!.fps), element: { id: "nome" } });
    expect(ctx!.file).toMatch(/index\.html$/);
    // Live drag: the preview follows, the file is not written until the release.
    const xb = (await x.boundingBox())!;
    await page.mouse.move(xb.x + 5, xb.y + xb.height / 2);
    await page.mouse.down();
    for (let i = 1; i <= 6; i++) await page.mouse.move(xb.x + 5 + i * 5, xb.y + xb.height / 2);
    await poll(() => liveValue("#nome", "x")).toBe(30);
    expect(await readHtml()).toBe(TARJA);
    await page.mouse.up();
    // #nome has no x animation: the value becomes its base (gsap.set before the timeline).
    await poll(readHtml).toMatch(/gsap\.set\("#nome", \{ ?x: ?30 ?\}\);/);
    await settled();
    expect(await liveValue("#nome", "x")).toBe(30);
    // Typing works too.
    await x.click();
    await x.fill("25");
    await x.press("Enter");
    await poll(readHtml).toMatch(/gsap\.set\("#nome", \{ ?x: ?25 ?\}\);/);
    await settled();
    await page.keyboard.press("Control+z");
    await poll(readHtml).toMatch(/x: ?30/);
    await settled();
    await page.keyboard.press("Control+z");
    await poll(readHtml).toBe(TARJA);
    await poll(() => liveValue("#nome", "x")).toBe(0);
  });

  it("the Crop section (edges grouped Top·Bottom / Left·Right, feather by dragging its text) writes the crop into the HTML; one stopwatch keys the whole crop; undo restores", async () => {
    await openByDoubleClick("hf1");
    await page.evaluate(() => window.chrisCut.sequence.seek(1));
    await page.locator('.seq-el[data-el="nome"]').click({ position: { x: 30, y: 8 } });
    const rows = page.locator(".seq-insp .seq-crop .prow");
    await rows.first().waitFor();
    expect(await rows.count()).toBe(2);
    expect(await page.locator(".seq-insp .seq-crop .watch").count()).toBe(1);
    // Left is the first value of the Left · Right row.
    const left = rows.nth(1).locator(".sc-in").first();
    await left.click();
    await left.fill("30");
    await left.press("Enter");
    await poll(readHtml).toMatch(/gsap\.set\("#nome", \{ ?"--crop-left": ?30 ?\}\);/);
    expect(await readHtml()).toMatch(/id="nome"[^>]*style="[^"]*mask-image: linear-gradient/);
    await settled();
    await poll(() => liveValue("#nome", "--crop-left")).toBe(30);
    expect(await page.locator(".seq-insp .seq-crop .anim").getAttribute("class")).not.toMatch(/animated/);
    // Feather: drag its text sideways.
    const fb = await box('.seq-insp .seq-crop .drag-text[data-prop="--crop-feather"]');
    await drag({ x: fb.x + 20, y: fb.y + fb.height / 2 }, { x: fb.x + 60, y: fb.y + fb.height / 2 });
    await poll(readHtml).toMatch(/"--crop-feather": ?[1-9]/);
    await settled();
    // The one stopwatch: a keyframe with every crop value at the playhead.
    await page.locator(".seq-insp .seq-crop .watch").click();
    await poll(readHtml).toMatch(/"--crop-top"[^)]*"--crop-right"|"--crop-right"[^)]*"--crop-top"/);
    await settled();
    await poll(() => page.locator(".seq-insp .seq-crop .anim").getAttribute("class")).toMatch(/animated/);
    for (let i = 0; i < 3; i++) {
      await page.keyboard.press("Control+z");
      await settled();
    }
    await poll(readHtml).toBe(TARJA);
  });

  it("crop on the preview: handles over the element; dragging an edge and Enter write one op; Esc drops; the mask is lifted only meanwhile", async () => {
    await openByDoubleClick("hf1");
    await page.evaluate(() => window.chrisCut.sequence.seek(1));
    await page.locator('.seq-el[data-el="nome"]').click({ position: { x: 30, y: 8 } });
    await page.locator(".seq-insp .seq-crop .crop-on-preview").click();
    const boxSel = ".seq-crop-layer.on .sc-box";
    await page.locator(boxSel).waitFor();
    const mask = () =>
      page.evaluate(() => (document.querySelector<HTMLIFrameElement>(".live-comp")?.contentDocument?.querySelector("#nome") as HTMLElement | null)?.style.getPropertyValue("mask-image") ?? "");
    const r = await page.locator(`${boxSel} .ch.r`).boundingBox();
    const b = await box(boxSel);
    const y = r!.y + r!.height / 2;
    await drag({ x: r!.x + r!.width / 2, y }, { x: r!.x + r!.width / 2 - b.width * 0.25, y });
    // Esc: nothing written.
    await page.keyboard.press("Escape");
    await poll(() => page.locator(".seq-crop-layer.on").count()).toBe(0);
    expect(await readHtml()).toBe(TARJA);
    // Again, Enter keeps: only the right edge, about 25 %.
    await page.locator(".seq-insp .seq-crop .crop-on-preview").click();
    await page.locator(boxSel).waitFor();
    expect(await mask()).toBe("none");
    const r2 = await page.locator(`${boxSel} .ch.r`).boundingBox();
    await drag({ x: r2!.x + r2!.width / 2, y }, { x: r2!.x + r2!.width / 2 - b.width * 0.25, y });
    await page.keyboard.press("Enter");
    await poll(readHtml).toMatch(/"--crop-right": ?2[3-7](\.\d)?/);
    expect(await readHtml()).not.toMatch(/"--crop-left": ?[1-9]/);
    await settled();
    await poll(mask).toMatch(/linear-gradient/);
    await page.keyboard.press("Control+z");
    await poll(readHtml).toBe(TARJA);
  });

  it("dragging a keyframe moves it in the file", async () => {
    await openByDoubleClick("hf1");
    // #cargo keyframes at 0.5 and 1 s: move the second to 1.5 s.
    const kfs = page.locator('[data-el="cargo"] ~ .seq-tween .seq-kf');
    const k2 = await kfs.nth(1).boundingBox();
    const cb = await box('.seq-el[data-el="cargo"]');
    const pps = cb.width / 4.2;
    await drag({ x: k2!.x + k2!.width / 2, y: k2!.y + k2!.height / 2 }, { x: k2!.x + k2!.width / 2 + pps * 0.5, y: k2!.y + k2!.height / 2 });
    await poll(readHtml).toContain('duration: 1 }, 0.5);');
    await settled();
    await page.keyboard.press("Control+z");
    await poll(readHtml).toBe(TARJA);
  });

  it("double click on a caption does NOT open a sequence (it edits the text)", async () => {
    // The playhead's ears lie over the captions lane: the playhead out of the way first.
    await page.evaluate(() => window.chrisCut.seek(window.chrisCut.state().duration));
    const b = await box('[data-sub="0"]');
    await page.mouse.dblclick(b.x + Math.min(20, b.width / 2), b.y + b.height / 2);
    await page.waitForTimeout(300);
    expect(await page.evaluate(() => window.chrisCut.sequence.isOpen)).toBe(false);
    expect(await page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.focus)).toBe("subtext");
    await page.locator("body").click({ position: { x: 700, y: 20 } });
  });

  it("an animation used twice shows the bar; Separar este clipe copies it and repoints only that clip (undoable)", async () => {
    await openByDoubleClick("hf1");
    const bar = page.locator(".seq-shared");
    await poll(() => bar.textContent()).toContain(t("sequence.shared", { n: "2" }));
    await bar.locator("button", { hasText: t("sequence.detach") }).click();
    await page.waitForFunction(() => window.chrisCut.sequence.state.assetId !== "tarja");
    expect(existsSync(path.join(dir, "animacoes", "tarja-2", "index.html"))).toBe(true);
    await page.waitForFunction(() => window.chrisCut.state().saveState === "saved");
    const p = await projectFile();
    const hf1 = p.clips.find((c) => c.id === "hf1")!;
    expect(hf1.asset).not.toBe("tarja");
    expect(p.assets.find((a) => a.id === hf1.asset)).toMatchObject({ type: "hyperframes", path: path.join("animacoes", "tarja-2", "index.html").split(path.sep).join("/") });
    expect(p.clips.find((c) => c.id === "hf2")!.asset).toBe("tarja");
    expect(await bar.isVisible()).toBe(false);
    // Editing the copy leaves the original alone.
    await page.evaluate(() => window.chrisCut.sequence.close());
    await page.keyboard.press("Control+z");
    await page.waitForFunction(() => window.chrisCut.store.project.clips.find((c) => c.id === "hf1")!.asset === "tarja");
  });

  it("an edit of the file outside the editor reloads the open sequence", async () => {
    await openByDoubleClick("hf1");
    await writeFile(html, TARJA.replace('data-start="0.5" data-duration="4.2"', 'data-start="2" data-duration="2.7"'));
    await page.waitForFunction(
      () => {
        const el = document.querySelector<HTMLElement>('.seq-el[data-el="cargo"]');
        return !!el && el.title.includes("2s → 4.7s");
      },
      null,
      { timeout: 10000 },
    );
    // It is one undo step ("Alteração externa").
    await settled();
    await page.keyboard.press("Control+z");
    await poll(readHtml).toBe(TARJA);
  });

  it("typing $titulo in a text makes it a variable; each clip of the project gets its own field in the inspector and the preview follows", async () => {
    await openByDoubleClick("hf1");
    await page.locator('.seq-el[data-el="cargo"]').click({ position: { x: 20, y: 8 } });
    const ta = page.locator('.seq-insp textarea[data-focus="seqtext"]');
    await expect.poll(() => ta.inputValue()).toBe("Reitora");
    // The text is the first section, before Motion.
    const titles = await page.locator(".seq-insp section > h3").allTextContents();
    const textAt = titles.findIndex((x) => x.startsWith(t("captionStyle.text")));
    expect(textAt).toBeGreaterThanOrEqual(0);
    expect(textAt).toBeLessThan(titles.findIndex((x) => x.startsWith(t("inspector.motion"))));
    await ta.fill("$titulo");
    await ta.press("Tab");
    await settled();
    // The element is bound and the variable declared with the text it showed as default.
    await poll(readHtml).toContain('data-track-index="2" data-var-text="titulo">Reitora</p>');
    expect(await readHtml()).toContain('{"id":"titulo","type":"string","label":"Titulo","default":"Reitora"}');
    await poll(() => page.locator('.seq-el[data-el="cargo"] .var-badge').textContent()).toBe("$titulo");
    await poll(() => page.locator(".seq-insp .var-badge").first().textContent()).toBe("$titulo");
    expect(await page.locator('.seq-insp [data-act="unbind-var"]').count()).toBe(1);

    // Back to the project: the clip's inspector lists the animation's variables.
    await page.evaluate(() => window.chrisCut.sequence.close());
    await page.waitForFunction(() => !window.chrisCut.sequence.isOpen);
    await page.evaluate(() => window.chrisCut.seek(1.5));
    await page.evaluate(() => window.chrisCut.store.select({ kind: "clip", id: "hf1" }));
    const field = page.locator('.insp [data-var="titulo"]');
    await field.waitFor({ timeout: 15000 });
    expect(await field.getAttribute("placeholder")).toBe("Reitora");
    expect(await page.locator(".insp [data-var]").evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.var))).toEqual(["nome", "cargo", "titulo"]);
    await field.click();
    await page.keyboard.type("Pró-reitor");
    // Live: the preview of this clip shows the new text while typing, without reloading its page.
    const liveText = () =>
      page.evaluate(
        () =>
          (window.chrisCut.engine as unknown as { live: { iframeFor(id: string): HTMLIFrameElement | null } }).live.iframeFor("hf1")?.contentDocument?.querySelector("#cargo")?.textContent ?? null,
      );
    await poll(liveText).toBe("Pró-reitor");
    expect(await page.evaluate(() => window.chrisCut.engine.liveClips)).toContain("hf1");
    // Saved in the clip (one undo step after the pause), the other clip untouched.
    await poll(async () => (await projectFile()).clips.find((c) => c.id === "hf1")!.variables).toEqual({ titulo: "Pró-reitor" });
    expect((await projectFile()).clips.find((c) => c.id === "hf2")!.variables).toBeUndefined();
    await poll(() => page.locator('.insp [data-var-row="titulo"].custom').count()).toBe(1);
    // Undo brings the default back (in the file and in the preview).
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.evaluate(() => window.chrisCut.store.undo());
    await poll(async () => (await projectFile()).clips.find((c) => c.id === "hf1")!.variables).toBeUndefined();
    await poll(liveText).toBe("Reitora");
  });

  it("layers: right-click menu (duplicate, hide, delete), Delete key, lane eye, lock and order; each one undo step", async () => {
    await openByDoubleClick("hf1");
    // Right click on the bar: duplicate.
    let b = await box('.seq-el[data-el="barra"]');
    await page.mouse.click(b.x + 20, b.y + b.height / 2, { button: "right" });
    await page.locator(".ctx-item", { hasText: t("timeline.duplicate") }).click();
    await poll(readHtml).toContain('id="barra-2"');
    await settled();
    await page.keyboard.press("Control+z");
    await poll(readHtml).toBe(TARJA);
    await settled();
    // Hide from the menu: dimmed on the timeline, hidden on the live page.
    b = await box('.seq-el[data-el="nome"]');
    await page.mouse.click(b.x + 20, b.y + b.height / 2, { button: "right" });
    await page.locator(".ctx-item", { hasText: t("sequence.hideEl") }).click();
    await poll(readHtml).toContain("data-chriscut-hidden");
    await page.waitForSelector('.seq-el.off[data-el="nome"]');
    await settled();
    await page.keyboard.press("Control+z");
    await poll(readHtml).toBe(TARJA);
    await settled();
    // Select the sound and press Delete: it goes, with its markup.
    b = await box('.seq-el[data-el="whoosh"]');
    await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
    await page.keyboard.press("Delete");
    await poll(readHtml).not.toContain('id="whoosh"');
    await settled();
    await page.keyboard.press("Control+z");
    await poll(readHtml).toBe(TARJA);
    await settled();
    // The lane's eye hides every element of the lane.
    const head = (lane: string) => page.locator(`[data-lane-head="${lane}"]`);
    await head("1").hover();
    await head("1").locator(".hb-i").first().click();
    await poll(readHtml).toMatch(/id="nome"[^>]*data-chriscut-hidden/);
    await settled();
    await head("1").hover();
    await head("1").locator(".hb-i").first().click();
    await poll(readHtml).toBe(TARJA);
    await settled();
    // Lock: no drag, no delete; the file stays.
    await head("0").hover();
    await head("0").locator(".hb-i").nth(1).click();
    await page.waitForSelector('.seq-el.locked[data-el="barra"]');
    b = await box('.seq-el[data-el="barra"]');
    await drag({ x: b.x + b.width * 0.5, y: b.y + b.height / 2 }, { x: b.x + b.width * 0.5 + 80, y: b.y + b.height / 2 });
    await page.keyboard.press("Delete");
    await poll(() => page.locator("#message").textContent()).toContain(t("sequence.lockedEl"));
    expect(await readHtml()).toBe(TARJA);
    await head("0").hover();
    await head("0").locator(".hb-i").nth(1).click();
    await page.waitForSelector('.seq-el.locked[data-el="barra"]', { state: "detached" });
    // Order: the bottom lane (the bar) goes up one; its lane is now 1 and paints over the name.
    await head("0").hover();
    await head("0").locator(".hb-i").nth(2).click();
    await poll(readHtml).toMatch(/id="barra"[^>]*data-track-index="1"/);
    expect(await readHtml()).toMatch(/id="nome"[^>]*data-track-index="0"/);
    await settled();
    await page.keyboard.press("Control+z");
    await poll(readHtml).toBe(TARJA);
  });

  it("a narrow window: the preview, its handles and the transport stay inside their column (nothing over the inspector)", async () => {
    const inside = () =>
      page.evaluate(() => {
        const r = (s: string) => document.querySelector(s)!.getBoundingClientRect();
        const center = r(".center"), insp = r("#inspector");
        const frame = window.chrisCut.sequence.isOpen ? r(".seq-frame") : r("#viewport");
        return { center: center.right <= insp.left + 1, frame: frame.right <= center.right + 1 && frame.left >= center.left - 1, transport: r(".transport").right <= center.right + 1 };
      });
    try {
      for (const open of [true, false]) {
        if (open) await openByDoubleClick("hf1");
        else await page.evaluate(() => window.chrisCut.sequence.close());
        for (const [w, hh] of [[1100, 700], [960, 640]]) {
          await page.setViewportSize({ width: w, height: hh });
          await poll(inside).toEqual({ center: true, frame: true, transport: true });
        }
        await page.setViewportSize({ width: 1440, height: 900 });
      }
      // The play button is still there; the frame steps went away first.
      await page.setViewportSize({ width: 1100, height: 700 });
      expect(await page.locator("#play").isVisible()).toBe(true);
    } finally {
      await page.setViewportSize({ width: 1440, height: 900 });
    }
  });

  it("Make editable: a repeat becomes one tween per cycle after both versions match frame by frame; undo restores; when they would differ, nothing changes", async () => {
    const fixed = TARJA.replace(
      `["#nome", "#cargo"].forEach((sel, i) => tl.to(sel, { opacity: 0, duration: 0.3 }, 4.4 + i * 0.1));`,
      `tl.to("#nome", { opacity: 0, duration: 0.3 }, 4.4);\n      tl.to("#cargo", { opacity: 0, duration: 0.3 }, 4.5);`,
    );
    const looped = fixed.replace(
      `tl.from("#nome", { y: 40, duration: 0.5, ease: "power2.out" }, 0.3);`,
      `tl.to("#nome", { y: -100, duration: 0.6, repeat: 2, yoyo: true, ease: "power2.out" }, 0.3);`,
    );
    await writeFile(html, looped);
    await openByDoubleClick("hf1");
    const pick = async () => {
      const b = await box('.seq-el[data-el="nome"]');
      await page.mouse.click(b.x + 10, b.y + b.height / 2);
      await page.waitForSelector(".seq-unroll button");
    };
    await pick();
    expect(await page.locator(".seq-unroll").textContent()).toContain(t("sequence.unrollRepeat", { n: "2", yoyo: " (yoyo)" }));
    await page.locator(".seq-unroll button").click();
    await poll(readHtml).not.toContain("repeat: 2");
    const out = await readHtml();
    expect(out).toContain(`tl.fromTo("#nome", { y: -100 }, { y: 0, duration: 0.6, ease: "power2.in", immediateRender: false }, 0.9);`);
    await poll(() => page.locator("#message").textContent()).toContain(t("sequence.unrolled"));
    await settled();
    // Each cycle is its own editable bar now.
    expect(await page.locator('.seq-el[data-el="nome"] ~ .seq-tween, .seq-tween').count()).toBeGreaterThan(3);
    await page.keyboard.press("Control+z");
    await poll(readHtml).toBe(looped);
    await settled();
    // The stylesheet moves the name down: GSAP starts from there, which the code does not say. The rewrite
    // would start the later cycles from 0, so the check finds a difference and nothing is written.
    const styled = looped.replace("#nome { position: absolute;", "#nome { transform: translateY(30px); position: absolute;");
    await page.evaluate(() => window.chrisCut.sequence.close());
    await writeFile(html, styled);
    await openByDoubleClick("hf1");
    await pick();
    await page.locator(".seq-unroll button").click();
    await poll(() => page.locator("#message").textContent()).toContain(t("sequence.unrollDiffers", { time: 0.9 }).split("(")[0].trim());
    expect(await readHtml()).toBe(styled);
  });

  it("no page errors", () => {
    expect(errors).toEqual([]);
  });
});
