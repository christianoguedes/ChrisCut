/**
 * The animation on the Windows installer's progress page (build/installer.nsh).
 *
 *   npm run installer:slides
 *
 * The slides are animated SVGs (SMIL) in build/installer-slides/ (they open in
 * any browser). NSIS cannot show SVG nor run a timer while it installs, but
 * the Windows animation control (SysAnimate32) plays an AVI by itself, in its
 * own thread, when it is uncompressed or RLE8. So this script captures every
 * slide frame by frame with Playwright's Chromium (the SVG's clock paused and
 * set to each frame's time, with the label of the app's own messages in each
 * language), reduces the frames to one 256-color palette with ffmpeg and
 * writes `build/installer-slides/slides-<en|pt|es|zh>.avi` (RLE8, drawn by
 * GDI itself, no codec). Then it decodes each AVI with ffmpeg and checks it
 * pixel by pixel. The AVIs are committed; run this again after changing a
 * slide or one of its labels.
 */
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright";
import { ffmpegPath } from "../src/core/ffmpeg.js";
import { setLocale, t, type Locale } from "../src/i18n/index.js";
import type { MessageKey } from "../src/i18n/messages/index.js";

const ROOT = path.resolve(import.meta.dirname, "..");
const DIR = path.join(ROOT, "build", "installer-slides");
const W = 400;
const H = 150;
const FPS = 10;
/** Each slide's length (its SVG animations loop every 3 s). */
const SECONDS = 3;
/** Slide file → the label: a message the app already shows (src/i18n). */
const SLIDES: [string, MessageKey][] = [
  ["1-script.svg", "script.tab"],
  ["2-captions.svg", "timeline.captions"],
  ["3-assistant.svg", "onboarding.sumAssistant"],
  ["4-cutout.svg", "cutout.title"],
  ["5-voice.svg", "inspector.voiceImprove"],
  ["6-animations.svg", "library.animations"],
];
const LANGS: [string, Locale][] = [
  ["en", "en-US"],
  ["pt", "pt-BR"],
  ["es", "es"],
  ["zh", "zh-CN"],
];

function run(args: string[], input?: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const p = spawn(ffmpegPath(), ["-hide_banner", "-loglevel", "error", ...args], { stdio: ["pipe", "pipe", "pipe"] });
    const out: Buffer[] = [];
    let err = "";
    p.stdout.on("data", (d: Buffer) => out.push(d));
    p.stderr.on("data", (d: Buffer) => (err += d.toString()));
    p.on("error", reject);
    p.on("close", (code) => (code === 0 ? resolve(Buffer.concat(out)) : reject(new Error(`ffmpeg ${args.join(" ")}: ${err}`))));
    p.stdin.end(input);
  });
}

const escapeXml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** One BI_RLE8 row (encoded runs, absolute runs of 3+ distinct pixels). */
function rle8Row(row: Uint8Array, out: number[]): void {
  let i = 0;
  const n = row.length;
  const runAt = (k: number) => {
    let r = 1;
    while (k + r < n && r < 255 && row[k + r] === row[k]) r++;
    return r;
  };
  while (i < n) {
    const r = runAt(i);
    if (r >= 3 || n - i < 3) {
      out.push(r, row[i]);
      i += r;
      continue;
    }
    // Literal stretch: until a run of 3 or more starts (at most 255 pixels).
    let j = i;
    while (j < n && j - i < 255 && runAt(j) < 3) j++;
    const len = j - i;
    if (len < 3) {
      for (let k = i; k < j; k++) out.push(1, row[k]);
    } else {
      out.push(0, len);
      for (let k = i; k < j; k++) out.push(row[k]);
      if (len % 2) out.push(0);
    }
    i = j;
  }
}

/** A whole frame: bottom-up rows, end of line after each, end of bitmap at the end. */
function rle8Frame(px: Uint8Array): Buffer {
  const out: number[] = [];
  for (let y = H - 1; y >= 0; y--) {
    rle8Row(px.subarray(y * W, (y + 1) * W), out);
    out.push(0, y === 0 ? 1 : 0);
  }
  return Buffer.from(out);
}

/** An AVI with one RLE8 video stream (what the animation control plays). */
function writeAvi(frames: Buffer[], palette: Buffer): Buffer {
  const fourcc = (s: string) => Buffer.from(s, "latin1");
  const u32 = (...v: number[]) => {
    const b = Buffer.alloc(4 * v.length);
    v.forEach((x, i) => b.writeUInt32LE(x >>> 0, 4 * i));
    return b;
  };
  const u16 = (...v: number[]) => {
    const b = Buffer.alloc(2 * v.length);
    v.forEach((x, i) => b.writeUInt16LE(x, 2 * i));
    return b;
  };
  const chunk = (id: string, data: Buffer) => Buffer.concat([fourcc(id), u32(data.length), data, data.length % 2 ? Buffer.alloc(1) : Buffer.alloc(0)]);
  const list = (type: string, ...items: Buffer[]) => chunk("LIST", Buffer.concat([fourcc(type), ...items]));
  const maxFrame = Math.max(...frames.map((f) => f.length));
  const buffer = maxFrame + (maxFrame % 2);
  const usPerFrame = Math.round(1e6 / FPS);
  // avih: MainAVIHeader (AVIF_HASINDEX).
  const avih = chunk("avih", Buffer.concat([u32(usPerFrame, buffer * FPS, 0, 0x10, frames.length, 0, 1, buffer, W, H), u32(0, 0, 0, 0)]));
  // strh: AVIStreamHeader; "RLE ": drawn by GDI itself, no decompressor.
  const strh = chunk("strh", Buffer.concat([fourcc("vids"), fourcc("RLE "), u32(0), u16(0, 0), u32(0, 1, FPS, 0, frames.length, buffer, 0xffffffff, 0), u16(0, 0, W, H)]));
  // strf: BITMAPINFOHEADER (BI_RLE8, 256 colors) + the palette (RGBQUAD).
  const strf = chunk("strf", Buffer.concat([u32(40, W, H), u16(1, 8), u32(1, maxFrame, 2835, 2835, 256, 0), palette]));
  const hdrl = list("hdrl", avih, list("strl", strh, strf));
  const movi = list("movi", ...frames.map((f) => chunk("00dc", f)));
  // idx1: offsets from the "movi" fourcc; every frame is a key frame.
  const idx: Buffer[] = [];
  let off = 4;
  for (const f of frames) {
    idx.push(Buffer.concat([fourcc("00dc"), u32(0x10, off, f.length)]));
    off += 8 + f.length + (f.length % 2);
  }
  const body = Buffer.concat([fourcc("AVI "), hdrl, movi, chunk("idx1", Buffer.concat(idx))]);
  return Buffer.concat([fourcc("RIFF"), u32(body.length), body]);
}

async function main(): Promise<void> {
  const font = (await readFile(path.join(ROOT, "assets", "fonts", "WorkSans-ExtraBold.ttf"))).toString("base64");
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
  const tmp = await mkdtemp(path.join(os.tmpdir(), "chris-slides-"));
  try {
    for (const [lang, locale] of LANGS) {
      setLocale(locale);
      const dir = path.join(tmp, lang);
      await rm(dir, { recursive: true, force: true });
      await mkdir(dir, { recursive: true });
      let n = 0;
      for (const [file, key] of SLIDES) {
        const svg = (await readFile(path.join(DIR, file), "utf8")).replace(/(<text id="label"[^>]*>)[^<]*(<\/text>)/, `$1${escapeXml(t(key))}$2`);
        await page.setContent(
          `<!doctype html><style>@font-face{font-family:'Work Sans';font-weight:800;src:url(data:font/ttf;base64,${font})}html,body{margin:0;background:#F0F0F0}svg{display:block}</style>${svg}`,
        );
        await page.evaluate(() => document.fonts.ready);
        // A label too wide for the card gets a smaller font.
        await page.evaluate((max) => {
          const label = document.getElementById("label") as unknown as SVGTextElement;
          for (let size = 16; size > 10 && label.getComputedTextLength() > max; size--) label.setAttribute("font-size", String(size - 1));
        }, W - 40);
        for (let f = 0; f < FPS * SECONDS; f++) {
          await page.evaluate((time) => {
            const s = document.querySelector("svg") as SVGSVGElement;
            s.pauseAnimations();
            s.setCurrentTime(time);
          }, f / FPS);
          await page.screenshot({ path: path.join(dir, `f${String(n++).padStart(4, "0")}.png`) });
        }
      }
      // One palette for every frame (the AVI has one), then the frames as palette indices (+ the palette after each).
      const input = ["-framerate", String(FPS), "-i", path.join(dir, "f%04d.png")];
      await run([...input, "-vf", "palettegen=max_colors=256:reserve_transparent=0:stats_mode=full", "-y", path.join(dir, "pal.png")]);
      const raw = await run([...input, "-i", path.join(dir, "pal.png"), "-lavfi", "paletteuse=dither=none", "-f", "rawvideo", "-pix_fmt", "pal8", "-"]);
      const size = W * H + 1024;
      if (raw.length !== n * size) throw new Error(`${lang}: ${raw.length} bytes of frames, ${n * size} expected`);
      // ffmpeg's palette: 32-bit ARGB in memory order (B, G, R, A): the same bytes as RGBQUAD, with A as the reserved 0.
      const palette = Buffer.from(raw.subarray(W * H, size));
      for (let i = 3; i < 1024; i += 4) palette[i] = 0;
      const frames: Buffer[] = [];
      const indices: Uint8Array[] = [];
      for (let i = 0; i < n; i++) {
        const px = raw.subarray(i * size, i * size + W * H);
        indices.push(px);
        frames.push(rle8Frame(px));
      }
      const avi = writeAvi(frames, palette);
      const out = path.join(DIR, `slides-${lang}.avi`);
      await writeFile(out, avi);
      // Check: ffmpeg decodes the AVI to exactly the frames it was made from.
      const back = await run(["-i", out, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]);
      if (back.length !== n * W * H * 3) throw new Error(`${lang}: the AVI decodes to ${back.length} bytes`);
      for (let i = 0; i < n; i++)
        for (let p = 0; p < W * H; p++) {
          const c = indices[i][p] * 4;
          const o = (i * W * H + p) * 3;
          if (back[o] !== palette[c + 2] || back[o + 1] !== palette[c + 1] || back[o + 2] !== palette[c]) throw new Error(`${lang}: frame ${i} differs at pixel ${p}`);
        }
      console.log(`${path.relative(ROOT, out)}: ${n} frames, ${(avi.length / 1024).toFixed(0)} KiB`);
    }
  } finally {
    await browser.close();
    await rm(tmp, { recursive: true, force: true });
  }
}

await main();
