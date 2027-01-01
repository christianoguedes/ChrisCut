/**
 * The animated captions of a whole edit made of blocks (src/render/caption-blocks.ts,
 * `ensureCaptionsVideo`): the layout (pure), and real renders: the video joined from blocks is
 * the video one run makes (same frames at the same times), a corrected word renders one block,
 * and nothing is rendered when nothing changed.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { existsSync, readdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { captionGroups, captionGroupTimes, ufcatCaptionStyle, type CaptionGroup } from "../src/core/captions.js";
import { runFfmpeg, runFfprobe } from "../src/core/ffmpeg.js";
import { CACHE_DIR } from "../src/core/proxy.js";
import { BLOCK_GAP_SECONDS, BLOCK_SECONDS, captionBlocks, captionParts } from "../src/render/caption-blocks.js";
import { blocksAtOnce, ensureCaptionsVideo } from "../src/render/captions.js";
import { parseProject, type Project } from "../src/schema/project.js";
import { freshDir } from "./helpers.js";

const FPS = 30;

/** A phrase of words said one after the other from `start`, each `each` seconds long. */
function phrase(item: number, start: number, words: string[], each = 0.3): CaptionGroup {
  const ws = words.map((text, i) => ({ text, start: start + i * each, end: start + (i + 1) * each }));
  return { item, words: ws, end: ws[ws.length - 1]!.end + 0.3 };
}
/** The frames a phrase is on screen at, as the page decides it (frame f is drawn at f / fps). */
function shown(g: CaptionGroup, fps = FPS): [number, number] {
  const from = Math.max(0, g.words[0]!.start - 0.02);
  return [Math.ceil(from * fps - 1e-6), Math.ceil(g.end * fps - 1e-6)];
}

describe("caption blocks: the layout", () => {
  it("talk without a pause is cut where a phrase has left the screen, once a block is long enough", () => {
    // Forty phrases of 1.5 s, one right after the other (each leaves the screen just before the next one enters).
    const groups = Array.from({ length: 40 }, (_, i) => ({ ...phrase(i, 0.1 + i * 1.5, ["a", "b", "c", "d"]), end: 0.1 + (i + 1) * 1.5 - 0.02 }));
    const total = 62 * FPS;
    const blocks = captionBlocks(groups, FPS, total);
    expect(blocks.length).toBeGreaterThan(3);
    // Every phrase in exactly one block, in order, whole inside it.
    expect(blocks.flatMap((b) => b.groups.map((g) => g.item))).toEqual(groups.map((g) => g.item));
    for (const b of blocks)
      for (const g of b.groups) {
        const [a, z] = shown(g);
        expect(a).toBeGreaterThanOrEqual(b.from);
        expect(z).toBeLessThanOrEqual(b.from + b.frames);
      }
    // No block over another; each at least the length asked (but the last) and not much more.
    for (let i = 0; i + 1 < blocks.length; i++) {
      expect(blocks[i]!.from + blocks[i]!.frames).toBeLessThanOrEqual(blocks[i + 1]!.from);
      expect(blocks[i + 1]!.from - blocks[i]!.from).toBeGreaterThanOrEqual(BLOCK_SECONDS * FPS);
      expect(blocks[i]!.frames).toBeLessThan((BLOCK_SECONDS + 3) * FPS);
    }
  });

  it("a silence ends a block of any length, and its frames are in no block", () => {
    const groups = [phrase(0, 1, ["um", "dois"]), phrase(1, 1.8, ["três"]), phrase(2, 1.8 + 0.6 + BLOCK_GAP_SECONDS + 0.5, ["quatro"]), phrase(3, 20, ["cinco"])];
    const total = 25 * FPS;
    const blocks = captionBlocks(groups, FPS, total);
    expect(blocks.map((b) => b.groups.map((g) => g.item))).toEqual([[0, 1], [2], [3]]);
    const parts = captionParts(blocks, total);
    expect(parts.reduce((n, p) => n + p.frames, 0)).toBe(total);
    // Nothing before the first phrase, between the blocks and after the last one.
    expect(parts.map((p) => !!p.block)).toEqual([false, true, false, true, false, true, false]);
    expect(parts[0]!.frames).toBe(blocks[0]!.from);
  });

  it("phrases on screen at the same time are never in two blocks", () => {
    // A long title stays while short phrases come and go: one block, however long.
    const title = { ...phrase(0, 0.5, ["título"]), end: 30, static: true };
    const groups = [title, ...Array.from({ length: 15 }, (_, i) => phrase(i + 1, 1 + i * 1.8, ["x", "y"]))];
    const blocks = captionBlocks(groups, FPS, 40 * FPS);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]!.from + blocks[0]!.frames).toBe(Math.ceil(30 * FPS));
  });

  it("the times a block's page gets are counted from its first frame, and the edit's length cuts the last block", () => {
    const groups = [phrase(0, 2.5, ["a", "b"]), phrase(1, 9.96, ["c", "d", "e"])];
    const blocks = captionBlocks(groups, FPS, 10 * FPS + 7);
    expect(blocks).toHaveLength(2);
    const [first, last] = blocks as [(typeof blocks)[number], (typeof blocks)[number]];
    expect(first.from).toBe(Math.ceil((2.5 - 0.02) * FPS));
    const times = captionGroupTimes(first.groups[0]!, first.from / FPS);
    expect(times.w[0]![0]).toBeCloseTo(2.5 - first.from / FPS, 6);
    expect(times.e).toBeCloseTo(groups[0]!.end - first.from / FPS, 6);
    // Where the phrase stands in the edit changes nothing in its block: the same phrases later are the same times.
    const later = captionBlocks(groups.map((g) => ({ ...g, end: g.end + 3, words: g.words.map((w) => ({ ...w, start: w.start + 3, end: w.end + 3 })) })), FPS, 20 * FPS);
    expect(captionGroupTimes(later[0]!.groups[0]!, later[0]!.from / FPS)).toEqual(times);
    expect(later[0]!.frames).toBe(first.frames);
    expect(last.from + last.frames).toBe(10 * FPS + 7);
    // A phrase that starts after the end is in no block.
    expect(captionBlocks([...groups, phrase(2, 30, ["z"])], FPS, 10 * FPS + 7)).toHaveLength(2);
  });

  it("how many blocks are rendered at the same time follows the processor and the performance mode", () => {
    expect(blocksAtOnce("max", 2)).toBe(1);
    expect(blocksAtOnce("max", 4)).toBe(2);
    expect(blocksAtOnce("max", 16)).toBe(3);
    expect(blocksAtOnce("balanced", 4)).toBe(1);
    expect(blocksAtOnce("balanced", 16)).toBe(2);
  });
});

const W = 270;
const H = 480;
const DURATION = 9;

/** Captions with word times: talk with no pause until 5 s, a silence, and one more phrase. */
function captioned(fix?: (p: Project) => void): Project {
  const item = (start: number, words: string[], each = 0.3) => ({
    start,
    end: start + words.length * each,
    text: words.join(" "),
    words: words.map((text, i) => ({ text, start: +(start + i * each).toFixed(3), end: +(start + (i + 1) * each).toFixed(3) })),
  });
  const p = parseProject({
    name: "Blocks",
    format: { aspect: "9:16", width: W, height: H, fps: FPS },
    assets: [],
    tracks: [{ id: "v1" }],
    clips: [],
    subtitles: {
      items: [item(0.2, ["primeiro", "bloco", "de", "fala"]), item(1.4, ["segue", "sem", "pausa"]), item(2.3, ["ainda", "falando", "aqui", "sim"]), item(3.5, ["quase", "no", "fim", "agora"]), item(7.0, ["depois", "do", "silêncio"])],
      style: { ...ufcatCaptionStyle(W, H), animation: "palavra", wordsPerPhrase: 4 },
    },
  });
  fix?.(p);
  return p;
}

/** The time of every frame of a video, as its file has them (ms). */
async function times(file: string): Promise<number[]> {
  const out = await runFfprobe(["-select_streams", "v:0", "-show_entries", "packet=pts", "-of", "csv=p=0", path.basename(file)], { cwd: path.dirname(file) });
  return out.split(/\r?\n/).map((l) => l.replace(/,/g, "").trim()).filter(Boolean).map(Number);
}

/** How different each frame of two transparent videos is over a plain background (mean squared error per frame, paired by their number). */
async function differences(a: string, b: string, dir: string): Promise<number[]> {
  const stats = `diff-${Math.random().toString(36).slice(2, 8)}.log`;
  // (in a time base of one frame: in the file's milliseconds a frame in three would be paired with the next picture)
  const byNumber = `settb=1/${FPS},setpts=N`;
  await runFfmpeg(
    [
      "-c:v", "libvpx-vp9", "-i", a, "-c:v", "libvpx-vp9", "-i", b, "-f", "lavfi", "-i", `color=c=0x336699:s=${W}x${H}:r=${FPS}`,
      "-lavfi", `[2:v]split[c1][c2];[0:v]${byNumber}[x];[1:v]${byNumber}[y];[c1][x]overlay=shortest=1,format=gbrp[p];[c2][y]overlay=shortest=1,format=gbrp[q];[p][q]psnr=stats_file=${stats}`,
      "-f", "null", "-",
    ],
    { cwd: dir },
  );
  const text = await readFile(path.join(dir, stats), "utf8");
  return text.split(/\r?\n/).filter(Boolean).map((l) => Number(/mse_avg:([\d.]+)/.exec(l)![1]));
}

describe("caption blocks: real renders", () => {
  let one: string;
  let two: string;
  let whole: string;
  let joined: string;
  let made: { blocks: number; rendered: number } | null = null;
  const project = captioned();
  const blocks = captionBlocks(captionGroups(project), FPS, DURATION * FPS, { seconds: 2 });
  const options = (dir: string) => ({ dir, duration: DURATION, animate: true, tarjas: [] });
  const inBlocks = (dir: string, p: Project, seen: (m: { blocks: number; rendered: number }) => void = () => {}) =>
    ensureCaptionsVideo(p, { ...options(dir), blocks: { seconds: 2 }, onBlocks: seen });
  const cached = (dir: string) => readdirSync(path.join(dir, CACHE_DIR, "legendas")).filter((n) => /^b-[0-9a-f]+\.webm$/.test(n));

  beforeAll(async () => {
    const root = await freshDir("caption-blocks");
    one = path.join(root, "one");
    two = path.join(root, "two");
    whole = await ensureCaptionsVideo(project, { ...options(one), blocks: false });
    joined = await inBlocks(two, project, (m) => (made = m));
  }, 300_000);

  it("the captions are several blocks, each rendered once, with one empty video for the silences", () => {
    expect(blocks.length).toBeGreaterThanOrEqual(3);
    // The silence before the last phrase is in no block.
    expect(blocks.at(-1)!.from).toBeGreaterThan(blocks.at(-2)!.from + blocks.at(-2)!.frames + FPS);
    expect(made).toEqual({ blocks: blocks.length, rendered: blocks.length + 1 });
    expect(cached(two)).toHaveLength(blocks.length + 1);
    // Nothing left of the join, nor of the blocks' own compositions.
    expect(readdirSync(path.join(two, CACHE_DIR, "legendas")).filter((n) => !n.endsWith(".webm"))).toEqual([]);
  });

  it("joined, they are the video one run makes: the same frames at the same times", async () => {
    const t1 = await times(whole);
    expect(t1).toHaveLength(DURATION * FPS);
    expect(await times(joined)).toEqual(t1);
    expect(t1).toEqual(t1.map((_, n) => Math.round((n * 1000) / FPS)));
    const d = await differences(whole, joined, path.dirname(joined));
    expect(d).toHaveLength(DURATION * FPS);
    // (the block's page and the whole page draw the very same picture at every frame, and the
    // renderer gives frame n the time n / fps in both: checked with screenshots. The files are
    // encoded apart, though, and the encoder is lossy. Measured here: 0.5 at most, 0.14 on
    // average; at 1080×1920 a word in the middle of its entrance reached 5.6 between the two,
    // with each of them 14 and 20 away from the exact picture. Another word in a phrase, as the
    // next test shows, is over 250.)
    expect(Math.max(...d)).toBeLessThan(12);
    expect(d.reduce((a, b) => a + b, 0) / d.length).toBeLessThan(1);
    // And there is something to compare: against the empty stretch, the phrases are there.
    const empty = await differences(whole, whole, path.dirname(whole));
    expect(Math.max(...empty)).toBe(0);
  }, 120_000);

  it("a corrected word renders its block alone; every other frame is the very same", async () => {
    const fixed = captioned((p) => {
      const it = p.subtitles.items[2]!;
      it.text = it.text.replace("falando", "cantando");
      it.words![1]!.text = "cantando";
    });
    let again: { blocks: number; rendered: number } | null = null;
    const next = await inBlocks(two, fixed, (m) => (again = m));
    expect(again).toEqual({ blocks: blocks.length, rendered: 1 });
    expect(next).not.toBe(joined);
    expect(cached(two)).toHaveLength(blocks.length + 2);
    const changed = blocks.find((b) => b.groups.some((g) => g.item === 2))!;
    const d = await differences(joined, next, path.dirname(next));
    const inside = d.slice(changed.from, changed.from + changed.frames);
    const outside = [...d.slice(0, changed.from), ...d.slice(changed.from + changed.frames)];
    expect(Math.max(...outside)).toBe(0);
    expect(Math.max(...inside)).toBeGreaterThan(50);
    // Asked again, nothing is rendered or joined: the video is there.
    let third = false;
    expect(await inBlocks(two, fixed, () => (third = true))).toBe(next);
    expect(third).toBe(false);
  }, 240_000);

  it("captions that are one block, a custom range and a project asked in one run keep the single run", async () => {
    const short = captioned((p) => void p.subtitles.items.splice(1));
    let told = false;
    const dir = path.join(path.dirname(one), "three");
    const file = await ensureCaptionsVideo(short, { ...options(dir), onBlocks: () => (told = true) });
    expect(existsSync(file)).toBe(true);
    expect(told).toBe(false);
    expect(cached(dir)).toEqual([]);
    expect(cached(one)).toEqual([]);
  }, 120_000);
});
