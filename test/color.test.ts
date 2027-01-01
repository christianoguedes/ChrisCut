/**
 * Colour of a clip (clips[].color): the pure table of colours, the render's
 * filter graph, a real render whose pixels are checked against the maths (so
 * "preview and render both wrong the same way" cannot pass), the preview
 * compared with that render colour by colour, the LUT file routes and the
 * inspector's row (one undo per action).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import {
  bakeLut,
  cleanColor,
  colorIsNeutral,
  colorKey,
  copyColorToFile,
  CubeError,
  cubeText,
  gradeColor,
  LUT_SIZE,
  parseCube,
  sampleCube,
  setClipColor,
  type ColorSettings,
} from "../src/core/color-grade.js";
import { ffmpegPath } from "../src/core/ffmpeg.js";
import { loadProject, saveProject } from "../src/core/project-io.js";
import { resolveTimeline } from "../src/core/timeline.js";
import { t, tn } from "../src/i18n/index.js";
import { buildRenderPlan } from "../src/render/plan.js";
import { render } from "../src/render/render.js";
import { parseProject } from "../src/schema/project.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import { comparePreview } from "./compare.js";
import { freshDir, inspTab, near, pixelAt } from "./helpers.js";

type RGB = [number, number, number];

/** A LUT that is easy to tell from no LUT: red and blue change places, green is flattened. */
function swapCube(size = 9): string {
  const lines = ["TITLE \"swap\"", "# red and blue change places", `LUT_3D_SIZE ${size}`, "DOMAIN_MIN 0 0 0", "DOMAIN_MAX 1 1 1"];
  for (let b = 0; b < size; b++) for (let g = 0; g < size; g++) for (let r = 0; r < size; r++) lines.push(`${(b / (size - 1)).toFixed(5)} ${(0.25 + (0.5 * g) / (size - 1)).toFixed(5)} ${(r / (size - 1)).toFixed(5)}`);
  return lines.join("\r\n") + "\r\n";
}

describe("colour: the table (pure)", () => {
  it("nothing set changes nothing; each control moves what it says", () => {
    const c: RGB = [0.6, 0.4, 0.2];
    expect(gradeColor({}, c)).toEqual(c);
    expect(colorIsNeutral({})).toBe(true);
    expect(colorIsNeutral(undefined)).toBe(true);
    expect(colorIsNeutral({ exposure: 0.1 })).toBe(false);
    expect(colorIsNeutral({ look: "bw" })).toBe(false);
    const lum = (x: RGB) => 0.2126 * x[0] + 0.7152 * x[1] + 0.0722 * x[2];
    expect(lum(gradeColor({ exposure: 0.5 }, c))).toBeGreaterThan(lum(c));
    expect(lum(gradeColor({ exposure: -0.5 }, c))).toBeLessThan(lum(c));
    // Contrast: away from mid grey on both sides.
    expect(gradeColor({ contrast: 0.5 }, [0.7, 0.7, 0.7])[0]).toBeGreaterThan(0.7);
    expect(gradeColor({ contrast: 0.5 }, [0.3, 0.3, 0.3])[0]).toBeLessThan(0.3);
    expect(gradeColor({ contrast: 0.5 }, [0.5, 0.5, 0.5])[0]).toBeCloseTo(0.5, 6);
    // Saturation −1 and the black and white look: grey.
    for (const s of [{ saturation: -1 }, { look: "bw" } as ColorSettings]) {
      const g = gradeColor(s, c);
      expect(Math.abs(g[0] - g[1]) + Math.abs(g[1] - g[2])).toBeLessThan(1e-6);
    }
    const sat = gradeColor({ saturation: 0.5 }, c);
    expect(sat[0] - sat[2]).toBeGreaterThan(c[0] - c[2]);
    // Temperature: warmer = more red, less blue, about as bright.
    const warm = gradeColor({ temperature: 0.6 }, [0.5, 0.5, 0.5]);
    expect(warm[0]).toBeGreaterThan(0.5);
    expect(warm[2]).toBeLessThan(0.5);
    expect(lum(warm)).toBeCloseTo(0.5, 3);
    const cool = gradeColor({ look: "cool" }, [0.5, 0.5, 0.5]);
    expect(cool[2]).toBeGreaterThan(cool[0]);
    // Never out of range.
    for (const v of gradeColor({ exposure: 1, contrast: 1, saturation: 1 }, [0.9, 0.1, 0.5])) expect(v >= 0 && v <= 1).toBe(true);
  });

  it("a .cube file is read (comments, title, CRLF, domain) and mixed in by its strength", () => {
    const cube = parseCube(swapCube());
    expect(cube.size).toBe(9);
    expect(cube.data.length).toBe(9 * 9 * 9 * 3);
    const out = sampleCube(cube, 0.8, 0.5, 0.1);
    expect(out[0]).toBeCloseTo(0.1, 4);
    expect(out[1]).toBeCloseTo(0.5, 4);
    expect(out[2]).toBeCloseTo(0.8, 4);
    // Between two points of the table: a straight line.
    expect(sampleCube(cube, 0.8, 0.5, 0.1 + 1 / 16)[0]).toBeCloseTo(0.1 + 1 / 16, 4);
    const half = gradeColor({ lut: "x.cube", lutStrength: 0.5 }, [0.8, 0.5, 0.1], cube);
    expect(half[0]).toBeCloseTo(0.45, 4);
    expect(half[2]).toBeCloseTo(0.45, 4);
    expect(gradeColor({ lut: "x.cube", lutStrength: 0 }, [0.8, 0.5, 0.1], cube)).toEqual([0.8, 0.5, 0.1]);
    expect(colorIsNeutral({ lut: "x.cube" }, cube)).toBe(false);
    expect(colorIsNeutral({ lut: "x.cube", lutStrength: 0 }, cube)).toBe(true);
    // The file is not there: the settings alone.
    expect(colorIsNeutral({ lut: "x.cube" })).toBe(true);
    // A 1D table: one curve for each channel.
    const one = parseCube("LUT_1D_SIZE 3\n0 0 0\n0.25 0.5 0.75\n1 1 1\n");
    expect(one.oneD).toBe(true);
    const s = sampleCube(one, 0.5, 0.25, 0.75);
    expect(s[0]).toBeCloseTo(0.25, 5);
    expect(s[1]).toBeCloseTo(0.25, 5);
    expect(s[2]).toBeCloseTo(0.875, 5);
  });

  it("what is not a LUT is refused, with its reason", () => {
    const reason = (text: string) => {
      try {
        parseCube(text);
        return "ok";
      } catch (e) {
        return e instanceof CubeError ? e.reason : String(e);
      }
    };
    expect(reason("")).toBe("empty");
    expect(reason("hello world\n")).toBe("empty");
    expect(reason("0 0 0\n1 1 1\n")).toBe("size");
    expect(reason("LUT_3D_SIZE 2\n0 0 0\n1 1 1\n")).toBe("count");
    expect(reason("LUT_3D_SIZE 2\n0 0 zero\n")).toBe("number");
    expect(reason("LUT_3D_SIZE 300\n")).toBe("tooLarge");
    expect(reason("LUT_3D_SIZE 1\n0 0 0\n")).toBe("size");
  });

  it("the baked table is what the maths gives at each point, and survives the .cube text", () => {
    const color: ColorSettings = { look: "cinema", exposure: 0.2, temperature: -0.3, lut: "x.cube", lutStrength: 0.7 };
    const file = parseCube(swapCube());
    const baked = bakeLut(color, file);
    expect(baked.size).toBe(LUT_SIZE);
    const n = LUT_SIZE;
    for (const [r, g, b] of [[0, 0, 0], [n - 1, 0, 0], [5, 17, 30], [n - 1, n - 1, n - 1]]) {
      const want = gradeColor(color, [r / (n - 1), g / (n - 1), b / (n - 1)], file);
      const i = (b * n * n + g * n + r) * 3;
      for (let ch = 0; ch < 3; ch++) expect(baked.data[i + ch]).toBeCloseTo(want[ch], 6);
    }
    const back = parseCube(cubeText(baked));
    expect(back.size).toBe(n);
    for (let i = 0; i < baked.data.length; i += 997) expect(back.data[i]).toBeCloseTo(baked.data[i], 5);
    // Between the table's points the error stays far under one step of 8 bits for the built-in looks.
    let worst = 0;
    const smooth: ColorSettings = { look: "cinema", exposure: 0.2, temperature: -0.3 };
    const table = bakeLut(smooth);
    for (let k = 0; k < 400; k++) {
      const c: RGB = [(k * 0.137) % 1, (k * 0.311) % 1, (k * 0.733) % 1];
      const a = sampleCube(table, ...c);
      const e = gradeColor(smooth, c);
      worst = Math.max(worst, ...a.map((v, j) => Math.abs(v - e[j])));
    }
    expect(worst).toBeLessThan(2.5 / 255);
  });

  it("the key tells grades apart; clean settings drop what says nothing", () => {
    expect(colorKey({ look: "bw" })).toBe(colorKey({ look: "bw", exposure: 0 }));
    expect(colorKey({ look: "bw" })).not.toBe(colorKey({ look: "warm" }));
    expect(colorKey({ exposure: 0.2 })).not.toBe(colorKey({ exposure: 0.21 }));
    expect(colorKey({ lut: "a.cube" }, "one")).not.toBe(colorKey({ lut: "a.cube" }, "two"));
    expect(colorKey({ lut: "a.cube", lutStrength: 0.5 }, "one")).not.toBe(colorKey({ lut: "a.cube" }, "one"));
    // A strength with no file read counts for nothing.
    expect(colorKey({ lut: "a.cube", lutStrength: 0.5 })).toBe(colorKey({}));
    expect(cleanColor({ exposure: 0, contrast: 0.12345, lutStrength: 0.5 })).toEqual({ contrast: 0.123 });
    expect(cleanColor({ lut: "a.cube", lutStrength: 1 })).toEqual({ lut: "a.cube" });
    expect(cleanColor({ lut: "a.cube", lutStrength: 0.4, saturation: 3 })).toEqual({ lut: "a.cube", lutStrength: 0.4, saturation: 1 });
  });

  it("set, clear and copy to the other clips of the file", () => {
    const p = parseProject({
      assets: [{ id: "a", type: "video", path: "a.mp4" }, { id: "b", type: "video", path: "b.mp4" }],
      tracks: [{ id: "v1" }],
      clips: [
        { id: "c1", asset: "a", track: "v1", start: 0, duration: 1 },
        { id: "c2", asset: "a", track: "v1", start: 1, duration: 1, color: { look: "warm" } },
        { id: "c3", asset: "b", track: "v1", start: 2, duration: 1 },
      ],
    });
    const on = setClipColor(p, "c1", {});
    expect(on.clips[0].color).toEqual({});
    expect(setClipColor(on, "c1", {})).toBe(on);
    const set = setClipColor(on, "c1", { look: "bw", exposure: 0.25, contrast: 0 });
    expect(set.clips[0].color).toEqual({ look: "bw", exposure: 0.25 });
    const all = copyColorToFile(set, "c1");
    expect(all.changed).toBe(1);
    expect(all.project.clips.map((c) => c.color)).toEqual([{ look: "bw", exposure: 0.25 }, { look: "bw", exposure: 0.25 }, undefined]);
    expect(copyColorToFile(all.project, "c1")).toEqual({ project: all.project, changed: 0 });
    const off = setClipColor(all.project, "c1", undefined);
    expect("color" in off.clips[0]).toBe(false);
    // Off on one clip, copied: the others lose theirs too.
    expect(copyColorToFile(off, "c1").project.clips.map((c) => c.color)).toEqual([undefined, undefined, undefined]);
    // The schema keeps the limits.
    expect(() => parseProject({ ...p, clips: [{ ...p.clips[0], color: { exposure: 2 } }] })).toThrow();
    expect(() => parseProject({ ...p, clips: [{ ...p.clips[0], color: { look: "sepia" } }] })).toThrow();
  });
});

describe("colour: render plan", () => {
  const plan = (clips: object[], o: { lut?: boolean; image?: boolean } = {}) => {
    const p = parseProject({
      assets: [{ id: "a", type: o.image ? "image" : "video", path: o.image ? "w.png" : "w.mp4" }],
      tracks: [{ id: "v1" }],
      clips: clips.map((c, i) => ({ id: `c${i + 1}`, asset: "a", track: "v1", start: i * 2, duration: 2, ...c })),
    });
    const media = new Map([["a", { kind: o.image ? "image" : "video", width: 1920, height: 1080, duration: 20, fps: 30, hasAudio: false } as never]]);
    return buildRenderPlan(p, resolveTimeline(p, media), {
      output: "o.mp4",
      inputFor: () => "i.mp4",
      ...(o.lut ? { lutFile: () => ({ cube: parseCube(swapCube()), id: "swap" }) } : {}),
    });
  };

  it("no colour, colour off and colour that changes nothing: the graph of before", () => {
    const plain = plan([{ crop: { left: 0.2 } }]);
    expect(plain.filterGraph).not.toContain("lut3d");
    expect(Object.keys(plain.files).filter((f) => f.endsWith(".cube"))).toEqual([]);
    expect(plan([{ crop: { left: 0.2 }, color: {} }]).filterGraph).toBe(plain.filterGraph);
    expect(plan([{ crop: { left: 0.2 }, color: { exposure: 0, lutStrength: 0.5 } }]).filterGraph).toBe(plain.filterGraph);
    // A LUT file that was not read (a plan only printed): the settings alone, so nothing here.
    expect(plan([{ crop: { left: 0.2 }, color: { lut: "luts/x.cube" } }]).filterGraph).toBe(plain.filterGraph);
  });

  it("one table per grade, read trilinear in RGB after the key, and made BT.709 by the scale that follows", () => {
    const r = plan([{ color: { look: "bw" }, chromaKey: { enabled: true, color: "green", similarity: 0.2, blend: 0 } }, { color: { look: "bw" } }, { color: { look: "warm", exposure: 0.2 } }]);
    const g = r.filterGraph;
    expect(g.match(/lut3d=file=grade-0\.cube:interp=trilinear/g)).toHaveLength(2);
    expect(g.match(/lut3d=file=grade-1\.cube:interp=trilinear/g)).toHaveLength(1);
    expect(Object.keys(r.files).filter((f) => f.endsWith(".cube")).sort()).toEqual(["grade-0.cube", "grade-1.cube"]);
    expect(r.files["grade-0.cube"].startsWith(`LUT_3D_SIZE ${LUT_SIZE}\n`)).toBe(true);
    expect(g.indexOf("chromakey")).toBeLessThan(g.indexOf("lut3d"));
    // Its own conversion to RGB (an automatic one could land before the BT.709 tag of an untagged video).
    expect(g).toMatch(/scale=in_color_matrix=bt709,format=rgba,lut3d=file=grade-0\.cube:interp=trilinear,scale=[^,]*:out_color_matrix=bt709:out_range=tv/);
    // No path in the graph: the table is a file beside it.
    expect(g).not.toMatch(/lut3d=file=[^,\]]*[\\/]/);
  });

  it("the blurred backdrop gets the same table; a rotated clip and a picture too", () => {
    const g = plan([{ color: { look: "cinema" }, backdrop: { blur: 0.5 }, transform: { scale: 0.5 } }]).filterGraph;
    expect(g.match(/lut3d=file=grade-0\.cube/g)).toHaveLength(2);
    expect(g.indexOf("lut3d")).toBeLessThan(g.indexOf("gblur"));
    expect(plan([{ color: { look: "cinema" }, transform: { rotation: 20 } }]).filterGraph).toMatch(/lut3d=file=grade-0\.cube:interp=trilinear,scale=/);
    expect(plan([{ color: { look: "cinema" } }], { image: true }).filterGraph).toMatch(/,scale,format=rgba,lut3d=file=grade-0\.cube:interp=trilinear,scale=/);
    // A camera that moves (keyframes): graded before the geometry.
    const moving = plan([{ color: { look: "cinema" }, keyframes: { x: [{ t: 0, v: 400 }, { t: 1, v: 700 }] } }]).filterGraph;
    expect(moving).toContain("lut3d=file=grade-0.cube");
  });

  it("a LUT file is part of the table: with it the grade differs, by its strength too", () => {
    const a = plan([{ color: { lut: "luts/x.cube" } }], { lut: true });
    expect(a.filterGraph).toContain("lut3d=file=grade-0.cube");
    const b = plan([{ color: { lut: "luts/x.cube", lutStrength: 0.5 } }], { lut: true });
    expect(b.files["grade-0.cube"]).not.toBe(a.files["grade-0.cube"]);
    // The swap LUT at full strength: pure red in, pure blue out (the table's second line is its second red step).
    const lines = a.files["grade-0.cube"].split("\n");
    expect(lines[LUT_SIZE].split(" ").map(Number)).toEqual([0, 0.25, 1]);
  });
});

/** The patches of the test picture (640×360, a 4×2 grid) and where their centres are in the 1280×720 frame. */
const PATCHES = ["0xc04030", "0x30a050", "0x3050c0", "0xd0c040", "0x808080", "0x404040", "0xc0c0c0", "0x905fa0"];
const centre = (i: number): [number, number] => [160 + (i % 4) * 320, 180 + Math.floor(i / 4) * 360];

describe("colour: render, preview and the inspector", () => {
  let dir: string;
  let file: string;
  let out: string;
  let srv: RunningServer;
  let browser: Browser;
  let page: Page;
  const errors: string[] = [];
  const cube = parseCube(swapCube());

  const COLORS: Record<string, ColorSettings> = {
    bw: { look: "bw" },
    ctl: { exposure: 0.3, contrast: -0.2, saturation: 0.4, temperature: 0.5 },
    cinema: { look: "cinema", exposure: -0.2 },
    lut: { look: "warm", lut: "luts/swap.cube", lutStrength: 0.6 },
    img: { look: "vivid", lut: "luts/swap.cube" },
  };
  /** Where each clip starts (one second each). */
  const AT: Record<string, number> = { plain: 0, bw: 1, ctl: 2, cinema: 3, lut: 4, imgplain: 5, img: 6, bd: 7, key: 8 };

  beforeAll(async () => {
    dir = await freshDir("color");
    const q = (c: string) => ["-f", "lavfi", "-i", `color=${c}:s=160x180:r=30:d=10`];
    const grid = "[0][1][2][3]hstack=inputs=4[t];[4][5][6][7]hstack=inputs=4[b];[t][b]vstack[v]";
    // The video is BT.709 and says so, as a phone's or a camera's file does (the browser reads a small
    // untagged video as BT.601: a difference between preview and render that has nothing to do with colour).
    execFileSync(ffmpegPath(), ["-v", "error", "-y", ...PATCHES.flatMap(q), "-filter_complex", `${grid};[v]scale=out_color_matrix=bt709:out_range=tv,format=yuv420p[v2]`, "-map", "[v2]", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-color_range", "tv", path.join(dir, "patches.mp4")]);
    execFileSync(ffmpegPath(), ["-v", "error", "-y", ...PATCHES.flatMap(q), "-filter_complex", grid, "-map", "[v]", "-frames:v", "1", path.join(dir, "patches.png")]);
    await mkdir(path.join(dir, "luts"), { recursive: true });
    await writeFile(path.join(dir, "luts", "swap.cube"), swapCube());
    file = path.join(dir, "Color.chris");
    const clip = (id: string, extra: object = {}) => ({ id, asset: "v", track: "v1", start: AT[id], in: AT[id], out: AT[id] + 1, ...extra });
    await saveProject(file, {
      format: { aspect: "16:9", width: 1280, height: 720, fps: 30 },
      assets: [
        { id: "v", type: "video", path: "patches.mp4" },
        { id: "i", type: "image", path: "patches.png" },
      ],
      tracks: [{ id: "v1" }],
      clips: [
        clip("plain"),
        clip("bw", { color: COLORS.bw }),
        clip("ctl", { color: COLORS.ctl }),
        clip("cinema", { color: COLORS.cinema }),
        clip("lut", { color: COLORS.lut }),
        { id: "imgplain", asset: "i", track: "v1", start: AT.imgplain, duration: 1 },
        { id: "img", asset: "i", track: "v1", start: AT.img, duration: 1, color: COLORS.img },
        clip("bd", { color: COLORS.bw, backdrop: { blur: 0.3 }, transform: { scale: 0.5 } }),
        clip("key", { color: COLORS.bw, chromaKey: { enabled: true, color: "#30A050", similarity: 0.08, blend: 0 } }),
      ],
      render: { output: "out/color.mp4" },
    });
    out = (await render(await loadProject(file))).output;
    srv = await startServer({ projectFile: file, port: 0, log: false });
    for (;;) {
      const jobs = (await (await fetch(srv.url + "/api/jobs")).json()) as { status: string }[];
      if (jobs.every((j) => j.status === "done")) break;
      await new Promise((r) => setTimeout(r, 200));
    }
    browser = await chromium.launch();
    page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (m) => m.type() === "error" && !/404|400/.test(m.text()) && errors.push(m.text()));
    await page.addInitScript(() => localStorage.setItem("chrisCut.chatOpen", "0"));
    await page.goto(srv.url);
    await page.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 90_000 });
  }, 300_000);

  afterAll(async () => {
    await browser?.close();
    await srv?.close();
  });

  const rendered = (id: string, i: number) => pixelAt(out, AT[id] + 0.5, ...centre(i));
  const graded = (c: ColorSettings, src: RGB): RGB => gradeColor(c, [src[0] / 255, src[1] / 255, src[2] / 255], c.lut ? cube : undefined).map((v) => Math.round(v * 255)) as RGB;

  it("the render's colours are the maths applied to the ungraded picture, patch by patch", async () => {
    for (const id of ["bw", "ctl", "cinema", "lut", "img"]) {
      for (let i = 0; i < PATCHES.length; i++) {
        const base = await rendered(id === "img" ? "imgplain" : "plain", i);
        const got = await rendered(id, i);
        const want = graded(COLORS[id], base);
        expect(near(got, want, 7), `${id}, patch ${i}: ${got} for ${want} (from ${base})`).toBe(true);
      }
    }
    // Sanity of the test itself: the grades really move the colours.
    expect(near(await rendered("lut", 0), await rendered("plain", 0), 20)).toBe(false);
    const grey = await rendered("bw", 0);
    expect(Math.max(...grey) - Math.min(...grey)).toBeLessThan(8);
  }, 120_000);

  it("the backdrop is graded with the clip; the key sees the source's own colours", async () => {
    // Half-size clip in black and white over its blurred backdrop: no colour anywhere, in the picture or around it.
    for (const [x, y] of [[40, 40], [1240, 680], [640, 40], ...[0, 3, 5].map((i) => [320 + centre(i)[0] / 2, 180 + centre(i)[1] / 2])]) {
      const c = await pixelAt(out, AT.bd + 0.5, x, y);
      expect(Math.max(...c) - Math.min(...c), `(${x}, ${y}): ${c}`).toBeLessThan(10);
    }
    // Keyed by the green patch's own colour (it would not match after turning grey): gone, the rest grey.
    expect(near(await rendered("key", 1), [0, 0, 0], 12)).toBe(true);
    const kept = await rendered("key", 0);
    expect(near(kept, await rendered("bw", 0), 6)).toBe(true);
  });

  /** The colour of the preview's screenshot at a point of the 1280×720 frame. */
  const shotPixel = (png: string, x: number, y: number): RGB => {
    const b = execFileSync(ffmpegPath(), ["-v", "error", "-i", png, "-vf", `scale=1280:720:flags=area,crop=16:16:${x - 8}:${y - 8},scale=1:1:flags=area,format=rgb24`, "-frames:v", "1", "-f", "rawvideo", "-"]);
    return [b[0], b[1], b[2]];
  };

  for (const id of ["plain", "bw", "ctl", "cinema", "lut", "img", "bd", "key"]) {
    it(`preview matches the render: ${id}`, async () => {
      const tt = AT[id] + 0.5;
      const shot = path.join(dir, `preview-${id}.png`);
      // The LUT file reaches the page a moment after the clip is first drawn: wait for it before looking.
      if (COLORS[id]?.lut) await expect.poll(() => page.evaluate((lut) => window.chrisCut.engine.grades.file(lut).state, COLORS[id].lut!)).toBe("ready");
      const r = await comparePreview(page, out, tt, shot, [160, 90]);
      console.log(`color ${id}: mean diff ${r.mean.toFixed(2)}, pixels off ${(r.bad * 100).toFixed(2)}%`);
      expect(r.bad).toBeLessThan(0.02);
      expect(r.mean).toBeLessThan(id === "bd" ? 8 : 5);
      if (id === "bd") return;
      // Patch by patch: the same colour as the render, within what the two decoders differ by without any colour.
      let worst = 0;
      for (let i = 0; i < PATCHES.length; i++) {
        const a = shotPixel(shot, ...centre(i));
        const b = await pixelAt(out, tt, ...centre(i));
        worst = Math.max(worst, ...a.map((v, j) => Math.abs(v - b[j])));
      }
      console.log(`color ${id}: worst patch difference ${worst}`);
      expect(worst).toBeLessThanOrEqual(10);
    }, 60_000);
  }

  describe("LUT files", () => {
    const post = (body: object) => fetch(srv.url + "/api/lut", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

    it("a chosen file is checked and copied into the project's luts folder, once per contents", async () => {
      const a = await post({ name: "C:\\\\Users\\\\me\\\\My Look.CUBE", text: swapCube(5) });
      expect(a.status).toBe(200);
      const rel = ((await a.json()) as { path: string }).path;
      expect(rel).toBe("luts/My Look.cube");
      expect(await readFile(path.join(dir, "luts", "My Look.cube"), "utf8")).toBe(swapCube(5));
      // The same contents again: the same file. Other contents under that name: a second file.
      expect(((await (await post({ name: "My Look.cube", text: swapCube(5) })).json()) as { path: string }).path).toBe(rel);
      expect(((await (await post({ name: "My Look.cube", text: swapCube(7) })).json()) as { path: string }).path).toBe("luts/My Look-2.cube");
      const back = await fetch(srv.url + "/api/lut?path=" + encodeURIComponent(rel));
      expect(back.status).toBe(200);
      expect(await back.text()).toBe(swapCube(5));
    });

    it("what is not a LUT is refused, saving and reading", async () => {
      const bad = await post({ name: "notes.cube", text: "these are my notes" });
      expect(bad.status).toBe(400);
      expect(((await bad.json()) as { error: string }).error).toBe(t("color.cube.empty"));
      expect(existsSync(path.join(dir, "luts", "notes.cube"))).toBe(false);
      expect((await post({ name: "x.cube", text: "LUT_3D_SIZE 2\n0 0 0\n" })).status).toBe(400);
      // The route never hands over another kind of file, whatever its name.
      expect((await fetch(srv.url + "/api/lut?path=Color.chris")).status).toBe(400);
      await writeFile(path.join(dir, "luts", "fake.cube"), "{\"secret\": true}");
      expect((await fetch(srv.url + "/api/lut?path=luts/fake.cube")).status).toBe(400);
      expect((await fetch(srv.url + "/api/lut?path=luts/nothing.cube")).status).toBe(404);
    });

    it("a render stops, by name, when a clip's LUT file is missing or is not a LUT", async () => {
      const lp = await loadProject(file);
      const withLut = (lut: string) => ({ ...lp, project: setClipColor(lp.project, "plain", { lut }) });
      await expect(render(withLut("luts/gone.cube"), { output: path.join(dir, "out", "gone.mp4"), range: { start: 0, end: 0.2 } })).rejects.toThrow(t("renderSrv.lutMissing", { file: "luts/gone.cube" }));
      await expect(render(withLut("luts/fake.cube"), { output: path.join(dir, "out", "fake.mp4"), range: { start: 0, end: 0.2 } })).rejects.toThrow(t("renderSrv.lutBad", { file: "luts/fake.cube" }));
    });
  });

  describe("the inspector's Color row", () => {
    const select = (id: string) => page.evaluate((id) => window.chrisCut.store.select({ kind: "clip", id }), id);
    const colorOf = (id: string) => page.evaluate((id) => window.chrisCut.store.project.clips.find((c) => c.id === id)!.color ?? null, id);
    const row = () => page.locator(".fx.color-sec");
    const undo = () => page.evaluate(() => window.chrisCut.store.undo());

    it("off by default; on shows the looks, the four controls and the LUT line, and counts on the tab", async () => {
      await select("plain");
      await inspTab(page, "effects");
      await expect.poll(() => row().count()).toBe(1);
      expect(await row().locator(".fx-label").textContent()).toBe(t("color.title"));
      expect(await row().locator(".fx-label").getAttribute("data-tip")).toBe(t("color.tip"));
      expect(await row().locator(".fx-body").count()).toBe(0);
      expect(await row().locator('[data-act="color-compare"]').count()).toBe(0);
      await row().locator('[data-act="color-toggle"]').check();
      await expect.poll(() => colorOf("plain")).toEqual({});
      expect(await row().locator(".color-looks button").allTextContents()).toEqual(["none", "vivid", "warm", "cool", "cinema", "bw"].map((l) => t(`color.look.${l}` as "color.look.none")));
      expect(await row().locator(".color-looks button.on").getAttribute("data-look")).toBe("none");
      expect(await row().locator(".f.slider > span").allTextContents()).toEqual(["exposure", "contrast", "saturation", "temperature"].map((k) => t(`color.${k}` as "color.exposure")));
      expect(await row().locator('[data-act="color-lut"]').getAttribute("data-tip")).toBe(t("color.lutChoose"));
      expect(await page.locator('.insp-tabs [data-tab="effects"] .tab-count, [role="tab"][data-tab="effects"] .tab-count').first().textContent()).toBe("1");
      // No sentence on screen: only labels and controls.
      expect(await row().locator("p, small").count()).toBe(0);
    });

    it("a look and a control are one step each; reset clears them; the switch takes the colour away", async () => {
      await row().locator('.color-looks [data-look="cinema"]').click();
      await expect.poll(() => colorOf("plain")).toEqual({ look: "cinema" });
      const box = row().locator('[data-color="exposure"] input[type="number"]');
      await box.fill("30");
      await box.press("Enter");
      await expect.poll(() => colorOf("plain")).toEqual({ look: "cinema", exposure: 0.3 });
      await undo();
      await expect.poll(() => colorOf("plain")).toEqual({ look: "cinema" });
      // A picture of the row for a person to look at (only when asked for).
      if (process.env.COLOR_SHOTS) await page.screenshot({ path: path.join(process.env.COLOR_SHOTS, "color-row.png") });
      await row().locator('.color-looks [data-look="none"]').click();
      await expect.poll(() => colorOf("plain")).toEqual({});
      expect(await row().locator('[data-act="color-reset"]').isDisabled()).toBe(true);
      await undo();
      await expect.poll(() => colorOf("plain")).toEqual({ look: "cinema" });
      await row().locator('[data-act="color-reset"]').click();
      await expect.poll(() => colorOf("plain")).toEqual({});
      await undo();
      await row().locator('[data-act="color-toggle"]').uncheck();
      await expect.poll(() => colorOf("plain")).toBe(null);
      await undo();
      await expect.poll(() => colorOf("plain")).toEqual({ look: "cinema" });
    });

    it("holding the eye shows the clip without its colour, only while held", async () => {
      const plain = () => page.evaluate(() => window.chrisCut.engine.plainColor);
      const eye = row().locator('[data-act="color-compare"]');
      expect(await eye.getAttribute("data-tip")).toBe(t("color.compare"));
      const b = (await eye.boundingBox())!;
      await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
      await page.mouse.down();
      await expect.poll(plain).toBe("plain");
      // Released anywhere: back.
      await page.mouse.move(b.x - 200, b.y + 100);
      await page.mouse.up();
      await expect.poll(plain).toBe(null);
      expect(await colorOf("plain")).toEqual({ look: "cinema" });
    });

    it("a LUT file is chosen from the computer, copied into the project, and has its strength; a bad one says why", async () => {
      const mine = path.join(dir, "Teal Orange.cube");
      await writeFile(mine, swapCube(5));
      await row().locator(".color-lut-file").setInputFiles(mine);
      await expect.poll(() => colorOf("plain")).toEqual({ look: "cinema", lut: "luts/Teal Orange.cube" });
      expect(existsSync(path.join(dir, "luts", "Teal Orange.cube"))).toBe(true);
      await expect.poll(() => row().locator(".color-lut-name").textContent()).toBe("Teal Orange");
      await expect.poll(() => page.evaluate(() => window.chrisCut.engine.grades.file("luts/Teal Orange.cube").state)).toBe("ready");
      const strength = row().locator('[data-color="lutStrength"] input[type="number"]');
      await strength.fill("40");
      await strength.press("Enter");
      await expect.poll(() => colorOf("plain")).toEqual({ look: "cinema", lut: "luts/Teal Orange.cube", lutStrength: 0.4 });
      await row().locator('[data-act="color-lut-remove"]').click();
      await expect.poll(() => colorOf("plain")).toEqual({ look: "cinema" });
      expect(await row().locator('[data-color="lutStrength"]').count()).toBe(0);
      // Not a LUT: nothing changes, and the row says why in a mark's tooltip.
      const bad = path.join(dir, "notes.cube");
      await writeFile(bad, "not a lut at all");
      await row().locator(".color-lut-file").setInputFiles(bad);
      await expect.poll(() => row().locator(".state-badge.error").getAttribute("data-tip")).toBe(t("color.cube.empty"));
      expect(await colorOf("plain")).toEqual({ look: "cinema" });
    });

    it("one button gives the same colour to the other clips of the file, in one step", async () => {
      const others = ["bw", "ctl", "cinema", "lut", "bd", "key"];
      const all = row().locator('[data-act="color-all"]');
      expect(await all.getAttribute("data-tip")).toBe(tn("color.toAll", others.length));
      await all.click();
      for (const id of others) await expect.poll(() => colorOf(id)).toEqual({ look: "cinema" });
      // The picture's clips are another file: untouched.
      expect(await colorOf("img")).toEqual(COLORS.img);
      await expect.poll(() => row().locator('[data-act="color-all"]').count()).toBe(0);
      await undo();
      await expect.poll(() => colorOf("bw")).toEqual(COLORS.bw);
      await expect.poll(() => colorOf("lut")).toEqual(COLORS.lut);
    });

    it("no errors in the page", () => {
      expect(errors).toEqual([]);
    });
  });
});
