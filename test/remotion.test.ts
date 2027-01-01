/**
 * Remotion animations (docs/PLAN-REMOTION.md, phase 1): installing Remotion
 * (pinned packages checked against their sha512, from a fake registry), the
 * folder format, the compile + headless probe (size, fps, duration, sounds),
 * the render with transparency, the live page at /rm/<asset>/ and the clip in
 * the editor: live in the preview, rendered when idle, in the final render
 * with its sound. Remotion itself comes from the devDependencies
 * (CHRISCUT_REMOTION_KIT in vitest.config.ts); it never ships in the app.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import * as tar from "tar";
import { chromium, type Browser, type Page } from "playwright";
import { makeSample } from "../examples/make-sample.js";
import { ffmpegPath, runFfprobe } from "../src/core/ffmpeg.js";
import { loadProject } from "../src/core/project-io.js";
import { ProbeCache, probe } from "../src/core/probe.js";
import { REMOTION_KIT } from "../src/core/remotion-kit-lock.js";
import { bundleFiles, isRemotionPath, pageHtml, previewBundle, renderRemotion } from "../src/core/remotion.js";
import { remotionVariables } from "../src/core/remotion-props.js";
import { remotionPublicSrc, remotionSequenceModel } from "../src/core/remotion-sequence.js";
import {
  addInterpolatePoint,
  applyEdits,
  audioVolumeCode,
  editInterpolate,
  frameAt,
  isSequenceTag,
  jsxTagAt,
  jsxTextNodes,
  offsetOf,
  placeOf,
  readAudioVolume,
  readInterpolate,
  readSequenceStyle,
  readSpring,
  setJsxNumber,
  setJsxStyle,
  setSpring,
  shiftStyleInputs,
  slotOf,
  solveNames,
  swapJsxSiblings,
  withCodeVars,
  writeSequenceStyle,
} from "../src/core/remotion-codemod.js";
import { z } from "zod";
import { zColor } from "@remotion/zod-types";
import type { Project } from "../src/schema/project.js";
import type { SequenceElement, SequenceModel } from "../src/core/hf-edit.js";
import { t } from "../src/i18n/index.js";
import { render } from "../src/render/render.js";
import { RemotionKit } from "../src/server/remotion-kit.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import type { ProjectSnapshot } from "../src/server/types.js";
import { fakeAgent } from "./fake-agent.js";
import { freshDir, near, openSequence, pixelAt } from "./helpers.js";

const FIXTURE = path.resolve(import.meta.dirname, "fixtures", "remotion-tarja");
/** The box of the fixture: #e85d04. */
const ORANGE = [0xe8, 0x5d, 0x04];

/** RGB of a pixel of a video frame at `ss` seconds. */
function framePixel(file: string, ss: number, x: number, y: number): Promise<number[]> {
  return new Promise((resolve, reject) => {
    const p = spawn(ffmpegPath(), ["-v", "error", "-c:v", "libvpx-vp9", "-ss", String(ss), "-i", file, "-frames:v", "1", "-vf", `crop=1:1:${x}:${y},format=rgba`, "-f", "rawvideo", "-"]);
    const chunks: Buffer[] = [];
    p.stdout.on("data", (d: Buffer) => chunks.push(d));
    p.on("close", (code) => (code === 0 ? resolve([...Buffer.concat(chunks)]) : reject(new Error(`ffmpeg ${code}`))));
  });
}

describe("installing Remotion (the kit)", () => {
  /** A fake registry: two small packages (one nested), served as npm tarballs. */
  async function fakeRegistry(dir: string) {
    const files = new Map<string, Buffer>();
    const pkgs = [];
    for (const [p, body] of [
      ["remotion", "export const v = 1;"],
      ["@remotion/player/node_modules/inner", "export const inner = 2;"],
    ] as const) {
      const src = path.join(dir, "src", p.replace(/\//g, "_"), "package");
      await mkdir(src, { recursive: true });
      await writeFile(path.join(src, "package.json"), JSON.stringify({ name: p.split("node_modules/").pop(), version: "1.0.0" }));
      await writeFile(path.join(src, "index.js"), body);
      const tgz = path.join(dir, `${p.replace(/\//g, "_")}.tgz`);
      await tar.c({ gzip: true, file: tgz, cwd: path.dirname(src) }, ["package"]);
      const buf = await readFile(tgz);
      const url = `https://registry.npmjs.org/${p}/-/x-1.0.0.tgz`;
      files.set(url.replace("https://registry.npmjs.org", "http://fake"), buf);
      pkgs.push({ path: p, version: "1.0.0", tarball: url, integrity: `sha512-${createHash("sha512").update(buf).digest("base64")}` });
    }
    const fetchFn = async (u: string) => (files.has(u) ? new Response(new Uint8Array(files.get(u)!)) : new Response("no", { status: 404 }));
    return { pkgs, fetchFn };
  }

  it("the pinned lockfile: exact versions from the npm registry, each with a sha512", () => {
    expect(REMOTION_KIT.length).toBeGreaterThan(10);
    for (const p of REMOTION_KIT) {
      expect(p.tarball.startsWith("https://registry.npmjs.org/")).toBe(true);
      expect(p.integrity).toMatch(/^sha512-/);
    }
    expect(REMOTION_KIT.find((p) => p.path === "remotion")?.version).toBe("4.0.549");
  });

  it("downloads every package in npm's layout, checks the checksums, replaces an older version", async () => {
    const dir = await freshDir("remotion-kit");
    const { pkgs, fetchFn } = await fakeRegistry(dir);
    const kitDir = path.join(dir, "kit");
    await mkdir(path.join(kitDir, "0.9", "node_modules"), { recursive: true });
    await writeFile(path.join(kitDir, "0.9", "installed.json"), "{}");
    const kit = new RemotionKit({ dir: kitDir, packages: pkgs, version: "1.0", fetch: fetchFn, registry: "http://fake" });
    expect(await kit.status()).toMatchObject({ installed: false, version: "1.0", installedVersion: "0.9" });
    await kit.install();
    const root = kit.root()!;
    expect(await readFile(path.join(root, "node_modules", "remotion", "index.js"), "utf8")).toBe("export const v = 1;");
    expect(existsSync(path.join(root, "node_modules", "@remotion", "player", "node_modules", "inner", "index.js"))).toBe(true);
    expect(await kit.status()).toEqual({ installed: true, version: "1.0" });
    expect(existsSync(path.join(kitDir, "0.9"))).toBe(false);
    await kit.uninstall();
    expect(kit.root()).toBeNull();
  });

  it("a package that does not match its checksum stops the install, leaving nothing behind", async () => {
    const dir = await freshDir("remotion-kit-bad");
    const { pkgs, fetchFn } = await fakeRegistry(dir);
    pkgs[1].integrity = `sha512-${createHash("sha512").update("other").digest("base64")}`;
    const kit = new RemotionKit({ dir: path.join(dir, "kit"), packages: pkgs, version: "1.0", fetch: fetchFn, registry: "http://fake" });
    await expect(kit.install()).rejects.toThrow(/checksum/);
    expect(kit.root()).toBeNull();
    expect((await kit.status()).error).toMatch(/checksum/);
  });
});

describe("a Remotion animation: probe and render", () => {
  let dir: string;
  let anim: string;
  beforeAll(async () => {
    dir = await freshDir("remotion-core");
    anim = path.join(dir, "tarja");
    await cp(FIXTURE, anim, { recursive: true });
  });

  it("the folder (or its remotion.chris.json) is a Remotion animation", () => {
    expect(isRemotionPath(anim)).toBe(true);
    expect(isRemotionPath(path.join(anim, "remotion.chris.json"))).toBe(true);
    expect(isRemotionPath(path.join(anim, "src"))).toBe(false);
  });

  it("probe: compiled and run in a headless browser; size, fps, duration and the sound from public/", async () => {
    const info = await probe(anim);
    expect(info).toMatchObject({ kind: "video", width: 360, height: 640, fps: 30, duration: 1.5, alpha: true, hasAudio: true });
    expect(info.hyperframes).toMatchObject({ engine: "remotion", composition: "Tarja", entry: path.join(anim, "remotion.chris.json") });
    expect(info.sounds).toHaveLength(1);
    expect(info.sounds![0]).toMatchObject({ src: "public/bip.mp3", kind: "audio", start: 10 / 30, mediaStart: 0, file: path.join(anim, "public", "bip.mp3") });
    expect(info.sounds![0].duration).toBeCloseTo(0.5, 1);
    // No schema: the props come from the default values (a hex string is a color).
    expect(info.hyperframes!.variables).toEqual([
      { id: "nome", type: "string", default: "Ana Souza" },
      { id: "cor", type: "color", default: "#e85d04" },
    ]);
    // Cached in the folder (outside the fingerprint): a second probe does not open a browser.
    expect(existsSync(path.join(anim, ".chris-cache"))).toBe(true);
  });

  it("parameters from the composition's zod schema: types, label, limits, color, enum; objects left out", async () => {
    const card = path.join(dir, "card");
    await cp(FIXTURE, card, { recursive: true });
    await writeFile(path.join(card, "remotion.chris.json"), JSON.stringify({ entry: "src/index.ts", composition: "Card" }));
    const info = await probe(card);
    expect(info.hyperframes!.variables).toEqual([
      { id: "nome", type: "string", label: "Nome na tarja", maxLength: 40, default: "Card" },
      { id: "cor", type: "color", default: "#2a9d8f" },
      { id: "destaque", type: "boolean", default: false },
      { id: "tamanho", type: "number", min: 10, max: 60, default: 28 },
      { id: "estilo", type: "enum", options: [{ value: "claro" }, { value: "escuro" }], default: "claro" },
    ]);
  });

  it("zod schemas read without running them: defaults, optional, descriptions, invalid ids", () => {
    const s = z.object({
      titulo: z.string().default("Olá").describe("Título"),
      opaco: z.boolean().optional(),
      cor: zColor().default("#fff"),
      "bad id": z.string(),
      n: z.number().nullable(),
      obj: z.object({ a: z.string() }),
    });
    expect(remotionVariables(s, { opaco: true })).toEqual([
      { id: "titulo", type: "string", label: "Título", default: "Olá" },
      { id: "opaco", type: "boolean", default: true },
      { id: "cor", type: "color", default: "#fff" },
      { id: "n", type: "number" },
    ]);
    expect(remotionVariables(null, { a: "x", b: 2, c: [1], d: { e: 1 }, f: () => 1 })).toEqual([
      { id: "a", type: "string", default: "x" },
      { id: "b", type: "number", default: 2 },
    ]);
    expect(remotionVariables(z.string(), undefined)).toEqual([]);
  });

  it("renders a WebM with transparency: the box slides in, the rest is see-through", async () => {
    const info = await probe(anim);
    const out = path.join(dir, "tarja.webm");
    await renderRemotion({ marker: info.path, entry: path.join(anim, "src", "index.ts"), composition: "Tarja", key: info.hyperframes!.key }, out, { width: 360, height: 640, props: { nome: "Bia" } });
    const meta = JSON.parse(await runFfprobe(["-print_format", "json", "-show_streams", "-show_format", out])) as { streams: { codec_name: string; width: number; tags?: Record<string, string> }[]; format: { duration: string } };
    expect(meta.streams[0]).toMatchObject({ codec_name: "vp9", width: 360 });
    expect(meta.streams[0].tags?.alpha_mode ?? meta.streams[0].tags?.ALPHA_MODE).toBe("1");
    expect(Number(meta.format.duration)).toBeCloseTo(1.5, 1);
    // Frame 30: the box in place (left 20, top 480). Frame 3: still off to the left.
    const inPlace = await framePixel(out, 1.0, 200, 530);
    expect(near(inPlace.slice(0, 3), ORANGE, 10)).toBe(true);
    expect(inPlace[3]).toBe(255);
    expect((await framePixel(out, 1.0, 200, 300))[3]).toBe(0);
    expect((await framePixel(out, 0.1, 200, 530))[3]).toBe(0);
  });

  it("crop inside the animation renders: a <Sequence>'s crop variables (fixed and interpolate()) cut its picture through the mask", async () => {
    const crop = path.join(dir, "tarja-crop");
    await cp(FIXTURE, crop, { recursive: true });
    const tsx = path.join(crop, "src", "Tarja.tsx");
    // The box goes inside a <Sequence>, which the editor writes the crop on.
    let src = (await readFile(tsx, "utf8")).replace(/(\s*)(<div style=\{\{ position: "absolute"[\s\S]*?<\/div>)/, '$1<Sequence name="Caixa">$1  $2$1</Sequence>');
    const line = src.split("\n").findIndex((l) => l.includes('<Sequence name="Caixa">'));
    const place = { line: line + 1, column: src.split("\n")[line].indexOf("<Sequence") };
    src = writeSequenceStyle(src, place, { crop: { "--crop-right": { static: 50 }, "--crop-bottom": { anim: { input: [15, 45], output: [0, 20] } } } });
    expect(src).toContain('"--crop-right": 50, "--crop-bottom": interpolate(frame, [15, 45], [0, 20]');
    await writeFile(tsx, src);
    const info = await probe(crop);
    const out = path.join(dir, "tarja-crop.webm");
    await renderRemotion({ marker: info.path, entry: path.join(crop, "src", "index.ts"), composition: "Tarja", key: info.hyperframes!.key }, out, { width: 360, height: 640, props: { nome: "Bia" } });
    // Frame 30: the box (x 20–340, y 480–580) keeps its left half (the crop's right edge is at x 180) and
    // loses its bottom 10 % of the frame (from y 576).
    const kept = await framePixel(out, 1.0, 100, 540);
    expect(near(kept.slice(0, 3), ORANGE, 10)).toBe(true);
    expect(kept[3]).toBe(255);
    expect((await framePixel(out, 1.0, 260, 540))[3]).toBe(0);
    expect((await framePixel(out, 1.0, 100, 579))[3]).toBe(0);
    expect((await framePixel(out, 1.0, 100, 570))[3]).toBe(255);
  });

  it("a compile error comes back with the file and line", async () => {
    const bad = path.join(dir, "ruim");
    await cp(FIXTURE, bad, { recursive: true });
    await writeFile(path.join(bad, "src", "Tarja.tsx"), "export const Tarja = () => <div>;\n");
    await expect(probe(bad)).rejects.toThrow(/code has an error: Tarja\.tsx:\d+:\d+: Unexpected end of file/);
  });

  it("a code file caught empty (being written) is refused by every build, the drag's preview too: never a component that is undefined", async () => {
    const mid = path.join(dir, "meio");
    await cp(FIXTURE, mid, { recursive: true });
    const entry = path.join(mid, "src", "index.ts");
    const tarja = path.join(mid, "src", "Tarja.tsx");
    const rootFile = path.join(mid, "src", "Root.tsx");
    const code = await readFile(tarja, "utf8");
    // Whole: both builds give the module, and the preview's has the text handed over in the file's place.
    expect(new TextDecoder().decode((await bundleFiles(entry, "meio-1", "/b")).get("bundle.js")!.contents)).toContain("Ana Souza");
    const edited = await previewBundle(entry, "/b", new Map([[tarja, code.replace("width: 320", "width: 333")]]));
    expect(edited).toContain("width: 333");
    expect(await readFile(tarja, "utf8")).toBe(code);
    // The component's file is empty on disk: its import would compile to `undefined`, and the page would throw
    // "A value of `undefined` was passed to the `component` prop".
    await writeFile(tarja, "");
    const empty = t("remotion.emptyFile", { file: "Tarja.tsx" });
    await expect(bundleFiles(entry, "meio-2", "/b")).rejects.toThrow(empty);
    await expect(previewBundle(entry, "/b", new Map([[rootFile, await readFile(rootFile, "utf8")]]))).rejects.toThrow(empty);
    // With its text handed over the preview does not read the file: it builds.
    expect(await previewBundle(entry, "/b", new Map([[tarja, code]]))).toContain("width: 320");
    // Written again: both build.
    await writeFile(tarja, code);
    expect((await bundleFiles(entry, "meio-3", "/b")).has("bundle.js")).toBe(true);
    expect(await previewBundle(entry, "/b", new Map())).toContain("width: 320");
  });

  it("Google Fonts: @remotion/google-fonts is part of Remotion's install and compiles (the fonts come from Google when it runs)", async () => {
    expect(REMOTION_KIT.find((p) => p.path === "@remotion/google-fonts")?.version).toBe("4.0.549");
    const gf = path.join(dir, "fonte");
    await cp(FIXTURE, gf, { recursive: true });
    const tarja = path.join(gf, "src", "Tarja.tsx");
    await writeFile(tarja, `import { loadFont } from "@remotion/google-fonts/Roboto";\nconst { fontFamily } = loadFont("normal", { weights: ["700"], subsets: ["latin"] });\n` + (await readFile(tarja, "utf8")).replace("font: \"bold 28px sans-serif\"", "fontFamily, fontWeight: 700, fontSize: 28"));
    const files = await bundleFiles(path.join(gf, "src", "index.ts"), "gf-1", "/b");
    const code = new TextDecoder().decode(files.get("bundle.js")!.contents);
    expect(code).toContain("fonts.gstatic.com");
    expect(code).not.toMatch(/from "@remotion\/google-fonts/);
  });

  it("the sequence model: hidden sequences pass their children up, calls go to the sequence they run in, spring() and unknown starts", () => {
    const m = remotionSequenceModel({
      id: "Intro",
      width: 1080,
      height: 1920,
      fps: 30,
      durationInFrames: 90,
      sequences: [
        { key: "a", type: "sequence", name: "Cena", from: 30, duration: 60, parent: null, showInTimeline: true, order: 0 },
        { key: "b", type: "sequence", name: "", from: 30, duration: 60, parent: "a", showInTimeline: false, order: 1 },
        { key: "c", type: "audio", name: "", from: 45, duration: 30, parent: "b", showInTimeline: true, src: "/rm/x/public/m%C3%BAsica.mp3?v=1", startMediaFrom: 15, order: 2 },
      ],
      calls: [
        { kind: "spring", loc: "1:1", delay: 5, frames: 20, from: 0, to: 1, offset: 30, first: 30, last: 89, source: { file: "src/Cena.tsx", line: 9, column: 16, prop: "scale" } },
        { kind: "interpolate", loc: "2:1", inputRange: [0, 10], outputRange: [0, 1], offset: null, first: 0, last: 89 },
      ],
    });
    expect(m.composition).toEqual({ id: "Intro", width: 1080, height: 1920, duration: 3, fps: 30 });
    expect(m.elements.map((e) => [e.id, e.label, e.parent, e.track, e.start, e.duration, e.kind])).toEqual([
      ["root", "Intro", undefined, 0, 0, 3, "composition"],
      ["s1", "Cena", "root", 1, 1, 2, "visual"],
      ["s2", "Audio", "s1", 2, 1.5, 1, "audio"],
    ]);
    expect(m.elements[2]).toMatchObject({ src: "public/música.mp3", mediaStart: 0.5 });
    expect(m.elements.every((e) => e.readOnly)).toBe(true);
    const spring = m.elements[1].tweens[0];
    expect(spring).toMatchObject({ method: "spring", props: ["scale"], start: 35 / 30, duration: 20 / 30, editable: false, targets: ["s1"] });
    expect(spring.keyframes.map((k) => k.values.scale)).toEqual([0, 1]);
    expect(spring.reason).toBe(t("remotionSeq.callAt", { where: "src/Cena.tsx:9" }));
    // Not driven by the frame alone: no place on the timeline.
    const free = m.elements[0].tweens[0];
    expect(free).toMatchObject({ method: "interpolate", start: null, keyframes: [], reason: t("remotionSeq.callUnknown") });
    expect(remotionPublicSrc("https://x.com/public/a.mp3")).toBeUndefined();
    expect(remotionPublicSrc("/rm/a/b.mp3")).toBeUndefined();
  });

  it("code edits: only the number literal changes; computed values, out-of-order keyframes and a lone keyframe are refused", () => {
    const src = [
      "// a comment with interpolate( and <Sequence",
      "const s = `${a}px`; const x = interpolate(frame, [0, /* in */ 15, 30], [-360, 0, 10], { extrapolateRight: \"clamp\" });",
      "const y = interpolate(frame, range, [0, 1]);",
      "  <Sequence name=\"A >\" from={10} style={{ top: 1 }}>",
      "  <Sequence durationInFrames={dur}>",
      "  <Sequence {...rest}>",
    ].join("\n");
    const x = { line: 2, column: src.split("\n")[1].indexOf("interpolate") };
    expect(readInterpolate(src, x)).toEqual({ input: [0, 15, 30], output: [-360, 0, 10] });
    expect(readInterpolate(src, { line: 3, column: 10 })).toBeNull();
    const moved = editInterpolate(src, x, { input: [[1, 20]], output: [[0, -200]] });
    expect(moved.split("\n")[1]).toBe("const s = `${a}px`; const x = interpolate(frame, [0, /* in */ 20, 30], [-200, 0, 10], { extrapolateRight: \"clamp\" });");
    expect(moved.split("\n").filter((l, i) => i !== 1)).toEqual(src.split("\n").filter((l, i) => i !== 1));
    expect(editInterpolate(src, x, { remove: 0 }).split("\n")[1]).toContain("interpolate(frame, [15, 30], [0, 10],");
    expect(editInterpolate(src, x, { remove: 2 }).split("\n")[1]).toContain("[0, /* in */ 15], [-360, 0],");
    expect(() => editInterpolate(src, x, { input: [[1, 40]] })).toThrow(t("remotionEdit.order"));
    const two = editInterpolate(src, x, { remove: 1 });
    expect(() => editInterpolate(two, x, { remove: 0 })).toThrow(t("remotionEdit.twoKeyframes"));
    expect(() => editInterpolate(src, { line: 3, column: 10 }, { output: [[0, 1]] })).toThrow(t("remotionEdit.computedRange", { line: 3 }));
    const seq = { line: 4, column: 2 };
    expect(setJsxNumber(src, seq, "from", 15).split("\n")[3]).toBe('  <Sequence name="A >" from={15} style={{ top: 1 }}>');
    expect(setJsxNumber(src, seq, "durationInFrames", 30).split("\n")[3]).toBe('  <Sequence durationInFrames={30} name="A >" from={10} style={{ top: 1 }}>');
    expect(setJsxNumber(src, seq, "from", null).split("\n")[3]).toBe('  <Sequence name="A >" style={{ top: 1 }}>');
    expect(() => setJsxNumber(src, { line: 5, column: 2 }, "durationInFrames", 3)).toThrow(t("remotionEdit.computed", { name: "durationInFrames", line: 5 }));
    // A spread may set anything: hands off.
    expect(() => setJsxNumber(src, { line: 6, column: 2 }, "from", 3)).toThrow(t("remotionEdit.computed", { name: "from", line: 6 }));
    // New keyframes go in input order; an existing time is refused.
    expect(addInterpolatePoint(src, x, 20, 5).split("\n")[1]).toContain("interpolate(frame, [0, /* in */ 15, 20, 30], [-360, 0, 5, 10],");
    expect(addInterpolatePoint(src, x, 40, 1).split("\n")[1]).toContain("[0, /* in */ 15, 30, 40], [-360, 0, 10, 1],");
    expect(() => addInterpolatePoint(src, x, 15, 1)).toThrow(t("remotionEdit.kfExists"));
    // Style: edit literal keys, add missing ones, create style={{}} when absent; computed values are left alone.
    expect(setJsxStyle(src, seq, { opacity: "0.5", top: "4" }).split("\n")[3]).toBe('  <Sequence name="A >" from={10} style={{ top: 4, opacity: 0.5 }}>');
    expect(setJsxStyle(src, seq, { top: null }).split("\n")[3]).toBe('  <Sequence name="A >" from={10} style={{ }}>');
    expect(setJsxStyle(src, { line: 5, column: 2 }, { scale: "2" }).split("\n")[4]).toBe("  <Sequence style={{ scale: 2 }} durationInFrames={dur}>");
    const comp = "<Sequence style={{ opacity: o, translate: '10px 5px' }} />";
    expect(() => setJsxStyle(comp, { line: 1, column: 0 }, { opacity: "1" })).toThrow(t("remotionEdit.computed", { name: "opacity", line: 1 }));
    expect(setJsxStyle(comp, { line: 1, column: 0 }, { translate: '"1px 2px"' })).toBe("<Sequence style={{ opacity: o, translate: \"1px 2px\" }} />");
    // Layer order: two adjacent siblings swap whole (children included); anything between them refuses.
    const tree = ["<AbsoluteFill>", "  <Sequence from={0}><b>{x > 1 ? <i /> : null}</b></Sequence>", "  <Sequence from={5} />", "  <>{a}</>", "</AbsoluteFill>"].join("\n");
    const s1 = { line: 2, column: 2 };
    const s2 = { line: 3, column: 2 };
    expect(swapJsxSiblings(tree, s2, s1).split("\n").slice(1, 3)).toEqual(["  <Sequence from={5} />", "  <Sequence from={0}><b>{x > 1 ? <i /> : null}</b></Sequence>"]);
    expect(() => swapJsxSiblings(tree, s1, { line: 4, column: 2 })).toThrow(t("remotionEdit.notAdjacent"));
    expect(jsxTagAt(tree, offsetOf(tree, s2)!).selfClosing).toBe(true);
  });

  it("codemod helpers: the frame variable (found, or declared, an arrow with an expression body becoming a block), texts, the <Audio>'s volume, spring()", () => {
    // An existing `const frame = useCurrentFrame()` is used as it is.
    const withFrame = `const A = () => {\n  const f = useCurrentFrame();\n  return <div />;\n};\n`;
    expect(frameAt(withFrame, withFrame.indexOf("<div"))).toEqual({ name: "f", edits: [] });
    // None: declared in the component; an arrow returning JSX directly gets a body.
    const arrow = `import { Sequence } from "remotion";\nexport const B = () => (\n  <Sequence from={3} />\n);\n`;
    const fa = frameAt(arrow, arrow.indexOf("<Sequence"));
    expect(fa.name).toBe("frame");
    const out = applyEdits(arrow, fa.edits);
    expect(out).toContain("const frame = useCurrentFrame();");
    expect(out).toMatch(/=> \{\n  const frame = useCurrentFrame\(\);\n  return \(\n  <Sequence from=\{3\} \/>\n\);\n\}/);
    // A name already taken: chrisFrame.
    const taken = `const C = () => {\n  const frame = 1;\n  return <div />;\n};\n`;
    expect(frameAt(taken, taken.indexOf("<div")).name).toBe("chrisFrame");
    // Texts of an element: literal text, a string in braces, an expression.
    const jsx = `<h1>Olá {"mundo"} {nome}</h1>`;
    const nodes = jsxTextNodes(jsx, 0);
    expect(nodes.filter((n) => n.kind === "text").map((n) => (n as { value: string }).value.trim()).filter(Boolean)).toEqual(["Olá", "mundo"]);
    expect(nodes.find((n) => n.kind === "expr")).toMatchObject({ code: "nome" });
    // <Audio volume>: a number, or a linear fade in the callback.
    const a1 = `<Audio src={s} volume={0.5} />`;
    expect(readAudioVolume(a1, jsxTagAt(a1, 0))).toEqual({ volume: 0.5, fadeIn: 0, fadeOut: 0 });
    const code = audioVolumeCode(0.8, 3, 6, 30)!;
    const a2 = `<Audio src={s} volume={${code}} />`;
    expect(readAudioVolume(a2, jsxTagAt(a2, 0))).toEqual({ volume: 0.8, fadeIn: 3, fadeOut: 6 });
    expect(audioVolumeCode(1, 0, 0, 30)).toBeNull();
    const a3 = `<Audio src={s} volume={vol} />`;
    expect(readAudioVolume(a3, jsxTagAt(a3, 0))).toBeNull();
    // spring(): literal keys read and written; a computed one locks it.
    const sp = `const v = spring({ frame, fps, delay: 5, durationInFrames: 20, from: 0, to: 1 });`;
    const place = { line: 1, column: sp.indexOf("spring") };
    expect(readSpring(sp, place)).toEqual({ delay: 5, durationInFrames: 20, from: 0, to: 1 });
    expect(setSpring(sp, place, { delay: 8, to: 2 })).toBe(`const v = spring({ frame, fps, delay: 8, durationInFrames: 20, from: 0, to: 2 });`);
    const sp2 = `const v = spring({ frame, fps, delay: d });`;
    expect(readSpring(sp2, { line: 1, column: sp2.indexOf("spring") })).toBeNull();
  });

  it("the official skill's conventions: <Interactive.*> as sequences, frame ranges with fps/durationInFrames, CSS string outputs", () => {
    expect(["Sequence", "Interactive.Div", "Interactive.Svg"].map(isSequenceTag)).toEqual([true, true, true]);
    expect(["Interactive", "Interactive.div", "AbsoluteFill", "Foo.Div"].map(isSequenceTag)).toEqual([false, false, false, false]);
    const vars = { fps: 30, durationInFrames: 90 };
    // Ranges written with names: numbers once their values are known (from the probe), else computed.
    const c = `interpolate(frame, [0, 0.5 * fps, fps * 2, durationInFrames - 15], [0, 1, 1, 0])`;
    const at = { line: 1, column: 0 };
    expect(readInterpolate(c, at)).toBeNull();
    expect(withCodeVars(vars, () => readInterpolate(c, at))).toEqual({ input: [0, 15, 60, 75], output: [0, 1, 1, 0] });
    expect(withCodeVars({ fps: 30 }, () => readInterpolate(c, at))).toBeNull();
    // Writing keeps the names: the factor of fps when it stays round, else a number added; the number of a sum.
    const ed = (input: [number, number][]) => withCodeVars(vars, () => editInterpolate(c, at, { input }));
    expect(ed([[1, 30]])).toContain("[0, fps, fps * 2, durationInFrames - 15]");
    expect(ed([[1, 20]])).toContain("[0, 0.5 * fps + 5, fps * 2,");
    expect(ed([[2, 45]])).toContain("fps * 1.5,");
    expect(ed([[3, 72]])).toContain("durationInFrames - 18]");
    expect(ed([[3, 90]])).toContain("durationInFrames]");
    expect(withCodeVars(vars, () => shiftStyleInputs(`<Sequence style={{ opacity: ${c} }} />`, { line: 1, column: 0 }, 6))).toContain("[6, 0.7 * fps, fps * 2.2, durationInFrames - 9]");
    // The names' values come from what the probe saw: one unknown name per item.
    const arr = `[durationInFrames - 15, durationInFrames, start + 2 * fps]`;
    expect(solveNames(arr, { start: 0, end: arr.length }, [75, 90, 70], { fps: 30 })).toEqual({ durationInFrames: 90, start: 10 });
    // translate/rotate as CSS strings in one interpolate(): x and y are slots of the same call.
    const tag = `<Interactive.Div name="Card" style={{ left: 60, translate: interpolate(frame, [0, 15], ["-600px 0px", "0px 20px"], { easing: Easing.spring({ damping: 200 }) }), rotate: interpolate(frame, [0, 10], ["0deg", "20deg"]) }}>`;
    const st = readSequenceStyle(tag, jsxTagAt(tag, 0))!;
    expect(st.x).toMatchObject({ kind: "anim", input: [0, 15], output: [-600, 0], unit: { unit: "px", slot: 0 } });
    expect(st.y).toMatchObject({ kind: "anim", input: [0, 15], output: [0, 20], unit: { unit: "px", slot: 1 } });
    expect(st.rotation).toMatchObject({ kind: "anim", output: [0, 20], unit: { unit: "deg", slot: 0 } });
    const xAt = placeOf(tag, (st.x as { at: number }).at);
    expect(editInterpolate(tag, xAt, { output: [[0, -500]], slot: { unit: "px", slot: 0 } })).toContain(`["-500px 0px", "0px 20px"]`);
    expect(editInterpolate(tag, xAt, { output: [[1, 7]], slot: { unit: "px", slot: 1 } })).toContain(`["-600px 0px", "0px 7px"]`);
    // A new keyframe on y: x where it is at that frame (linear between its keyframes).
    expect(addInterpolatePoint(tag, xAt, 6, -40, { unit: "px", slot: 1 })).toContain(`[0, 6, 15], ["-600px 0px", "-360px -40px", "0px 20px"]`);
    const three = addInterpolatePoint(tag, xAt, 6, -40, { unit: "px", slot: 1 });
    expect(editInterpolate(three, xAt, { remove: 0, slot: { unit: "px", slot: 0 } })).toContain(`interpolate(frame, [6, 15], ["-360px -40px", "0px 20px"]`);
    // x set to a fixed value: y keeps its animation as its own call, with the same frame, range and options.
    const fixed = writeSequenceStyle(tag, { line: 1, column: 0 }, { translate: [{ static: 30 }, slotOf(tag, st.y)] });
    expect(fixed).toContain("translate: `30px ${interpolate(frame, [0, 15], [0, 20], { easing: Easing.spring({ damping: 200 }) })}px`");
    expect(fixed).not.toContain("useCurrentFrame");
  });

  it("the page escapes what it embeds", () => {
    const html = pageHtml({ vendorBase: "/v/", bundleUrl: "/b.js", staticBase: "/p", composition: "</script><b>", mode: "live" });
    expect(html).not.toContain("</script><b>");
    expect(html).toContain('"react":"/v/react.js"');
  });
});

describe("a Remotion clip in the editor", () => {
  let dir: string;
  let srv: RunningServer;
  let browser: Browser;
  let page: Page;
  let assetId: string;
  let clipId: string;
  const agent = fakeAgent();
  const errors: string[] = [];
  let busy: NodeJS.Timeout | undefined;
  const snap = async () => (await (await fetch(srv.url + "/api/project")).json()) as ProjectSnapshot;
  const hold = () => {
    clearInterval(busy);
    busy = setInterval(() => void fetch(srv.url + "/api/activity", { method: "POST" }).catch(() => {}), 300);
  };
  const release = () => clearInterval(busy);

  /** Frame-pixel RGB of the preview canvas (1080×1920 frame coordinates). */
  const previewPixel = (x: number, y: number) =>
    page.evaluate(
      ([x, y]) => {
        const c = document.getElementById("preview") as HTMLCanvasElement;
        const k = c.width / 1080;
        const cv = document.createElement("canvas");
        cv.width = c.width;
        cv.height = c.height;
        const ctx = cv.getContext("2d")!;
        ctx.drawImage(c, 0, 0);
        return [...ctx.getImageData(Math.round(x * k), Math.round(y * k), 1, 1).data].slice(0, 3);
      },
      [x, y],
    );

  beforeAll(async () => {
    dir = await freshDir("remotion-editor");
    const file = await makeSample(dir, { long: false });
    await cp(FIXTURE, path.join(dir, "animacoes", "tarja-rm"), { recursive: true });
    srv = await startServer({ projectFile: file, port: 0, log: false, agentQuery: agent.query, idleRenderMs: 1500 });
    hold();
    agent.script.push([{ tools: [{ name: "add_hyperframes", input: { path: "animacoes/tarja-rm", start: 0.5, name: "Tarja React" } }] }, { text: "ok" }]);
    await fetch(srv.url + "/api/chat", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "põe a tarja" }) });
    for (let i = 0; i < 600 && !agent.results[0]?.length; i++) await new Promise((r) => setTimeout(r, 100));
    const s = await snap();
    assetId = s.project.assets.find((a) => a.type === "remotion")!.id;
    clipId = s.project.clips.find((c) => c.asset === assetId)!.id;
    browser = await chromium.launch({ args: ["--enable-blink-features=CanvasDrawElement"] });
    page = await browser.newPage({ viewport: { width: 1500, height: 900 } });
    // With the test that was running and the stack: "an error" alone never said which step of the editor threw.
    page.on("pageerror", (e) => errors.push(`during "${expect.getState().currentTestName ?? "setup"}": ${e.stack || e.message}`));
    // The code beside the preview (these tests use it with the timeline); the floating window has its own test.
    await page.addInitScript(() => (localStorage.setItem("chrisCut.chatOpen", "0"), localStorage.getItem("chrisCut.codeFloating") ?? localStorage.setItem("chrisCut.codeFloating", "0")));
    await page.goto(srv.url);
    await page.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 90_000 });
  }, 120_000);

  afterAll(async () => {
    release();
    await browser?.close();
    await srv?.close();
  });

  it("the asset points at the marker; the snapshot has the size, the sound and the live page", async () => {
    const s = await snap();
    expect(s.project.assets.find((a) => a.id === assetId)).toMatchObject({ type: "remotion", path: path.join("animacoes", "tarja-rm", "remotion.chris.json"), name: "tarja-rm" });
    expect(s.media[assetId]).toMatchObject({ kind: "video", width: 360, height: 640, duration: 1.5, alpha: true });
    expect(s.media[assetId].sounds).toHaveLength(1);
    expect(s.media[assetId].hyperframes!.live).toMatch(new RegExp(`^/rm/${assetId}/page\\.html\\?mode=live&k=`));
    expect(s.project.clips.find((c) => c.id === clipId)).toMatchObject({ start: 0.5, name: "Tarja React" });
  });

  it("serves the page, the compiled module, public/ files and the shared modules; nothing outside the folder", async () => {
    const base = `${srv.url}/rm/${assetId}/`;
    const html = await (await fetch(base + "page.html?mode=live")).text();
    expect(html).toContain('"remotion":"/rm/_v/remotion-live.js"');
    const js = await fetch(base + "b/bundle.js");
    expect(js.headers.get("content-type")).toMatch(/javascript/);
    const code = await js.text();
    expect(code).toContain('from "remotion"');
    expect(code).not.toMatch(/function useState|__SECRET_INTERNALS/);
    expect((await fetch(base + "public/bip.mp3")).status).toBe(200);
    expect((await fetch(base + "public/..%2Fremotion.chris.json")).status).toBe(404);
    expect((await fetch(base + "public/%2E%2E/src/Tarja.tsx")).status).toBe(404);
    expect((await fetch(`${srv.url}/rm/_v/runtime.js`)).status).toBe(200);
    expect((await fetch(`${srv.url}/rm/nao-existe/page.html`)).status).toBe(404);
  });

  it("the media library lists it under Animations, as its folder, with its files", async () => {
    const item = page.locator(".lib-item.anim").filter({ hasText: "tarja-rm" });
    await expect.poll(() => item.count()).toBe(1);
    expect(await page.locator(".lib-group").textContent()).toContain(t("library.animations"));
    expect(await item.locator(".meta").textContent()).toContain("Remotion · animacoes/tarja-rm/");
    const open = page.locator(".lib-files:not([hidden])");
    // Opened once (a second click would close it again).
    if (!(await open.count())) {
      await item.hover();
      await item.locator('[data-act="files"]').click();
    }
    // One wait for the whole list: the library is drawn again (and the list read again) whenever the editor's state changes.
    await expect.poll(async () => ({ files: await open.locator(".lib-file .p").allTextContents(), problems: await open.locator(".lib-problem").count() })).toMatchObject({ files: expect.arrayContaining(["src/Tarja.tsx", "public/bip.mp3"]), problems: 0 });
  });

  it("without a render, the preview shows it live: the box slides in", async () => {
    expect(await page.evaluate(() => window.chrisCut.engine.liveSupported)).toBe(true);
    await page.evaluate(() => window.chrisCut.seek(1.2)); // frame 21: in place
    await page.evaluate(() => window.chrisCut.engine.ready());
    expect(await page.evaluate(() => window.chrisCut.engine.liveClips)).toEqual([clipId]);
    expect(near(await previewPixel(300, 1470), ORANGE, 14)).toBe(true);
    await page.evaluate(() => window.chrisCut.seek(0.6)); // frame 3: only its right end is in
    await page.evaluate(() => window.chrisCut.engine.ready());
    expect(near(await previewPixel(100, 1470), ORANGE, 14)).toBe(true);
    expect(near(await previewPixel(300, 1470), ORANGE, 60)).toBe(false);
  });

  it("renders when idle; then the preview plays the video, which matches the live frame", async () => {
    release();
    await expect.poll(async () => (await snap()).media[assetId].hyperframes?.status, { timeout: 120000, interval: 500 }).toBe("ready");
    hold();
    await expect.poll(() => page.evaluate(() => window.chrisCut.engine.liveClips.length), { timeout: 10000 }).toBe(0);
    await page.evaluate(() => window.chrisCut.seek(1.2));
    await page.evaluate(() => window.chrisCut.engine.ready());
    expect(near(await previewPixel(300, 1470), ORANGE, 14)).toBe(true);
  });

  it("the final render overlays it, and mixes its sound from frame 10", async () => {
    const lp = await loadProject(path.join(dir, "Exemplo.chris"));
    const still = path.join(dir, "out", "f.png");
    await render(lp, { still: true, range: { start: 1.2, end: 1.3 }, output: still, probeCache: new ProbeCache() });
    expect(near(await pixelAt(still, 0, 300, 1470), ORANGE, 14)).toBe(true);
    expect(near(await pixelAt(still, 0, 300, 1300), ORANGE, 60)).toBe(false);
    // The beep (880 Hz) starts 0.5 + 10/30 s into the video: louder there than just before.
    const out = path.join(dir, "out", "a.mp4");
    await render(lp, { range: { start: 0, end: 1.5 }, output: out, probeCache: new ProbeCache() });
    const level = async (ss: number) => {
      const r = await new Promise<string>((resolve) => {
        const p = spawn(ffmpegPath(), ["-v", "info", "-ss", String(ss), "-t", "0.15", "-i", out, "-af", "bandpass=f=880:w=60,volumedetect", "-f", "null", "-"]);
        let e = "";
        p.stderr.on("data", (d) => (e += String(d)));
        p.on("close", () => resolve(e));
      });
      return Number(r.match(/mean_volume: (-?[\d.]+) dB/)?.[1] ?? -99);
    };
    expect((await level(0.9)) - (await level(0.6))).toBeGreaterThan(15);
  });

  it("two lower thirds from the same folder, each with its own name and color: preview and render", async () => {
    const s = await snap();
    expect(s.media[assetId].hyperframes!.variables!.map((v) => v.id)).toEqual(["nome", "cor"]);
    const p = structuredClone(s.project) as Project;
    const first = p.clips.find((c) => c.id === clipId)!;
    p.clips.push({ ...structuredClone(first), id: "rm2", start: 3, name: "Segunda", variables: { nome: "Bia", cor: "#0077b6" } });
    const put = await fetch(srv.url + "/api/project", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(p) });
    expect(put.status).toBe(200);
    await page.waitForFunction(() => window.chrisCut.state().clips > 0 && window.chrisCut.store.project.clips.some((c) => c.id === "rm2"));
    const BLUE = [0x00, 0x77, 0xb6];
    // Live: the second clip has no render for its values yet.
    await page.evaluate(() => window.chrisCut.seek(3.7));
    await page.evaluate(() => window.chrisCut.engine.ready());
    expect(near(await previewPixel(300, 1470), BLUE, 14)).toBe(true);
    await page.evaluate(() => window.chrisCut.seek(1.2));
    await page.evaluate(() => window.chrisCut.engine.ready());
    expect(near(await previewPixel(300, 1470), ORANGE, 14)).toBe(true);
    // Final render: one WebM per set of values.
    const lp = await loadProject(path.join(dir, "Exemplo.chris"));
    const still = path.join(dir, "out", "f2.png");
    await render(lp, { still: true, range: { start: 3.7, end: 3.8 }, output: still, probeCache: new ProbeCache() });
    expect(near(await pixelAt(still, 0, 300, 1470), BLUE, 14)).toBe(true);
    const still1 = path.join(dir, "out", "f1.png");
    await render(lp, { still: true, range: { start: 1.2, end: 1.3 }, output: still1, probeCache: new ProbeCache() });
    expect(near(await pixelAt(still1, 0, 300, 1470), ORANGE, 14)).toBe(true);
  });

  it("double click opens it as a read-only sequence: tracks, the sound and its waveform, interpolate() keyframes with the code line; it plays", async () => {
    const r = (await (await fetch(`${srv.url}/api/sequence/${assetId}`)).json()) as { engine: string; live: string; model: SequenceModel };
    expect(r.engine).toBe("remotion");
    expect(r.live).toMatch(new RegExp(`^/rm/${assetId}/page\\.html\\?mode=live&k=`));
    const els = r.model.elements;
    expect(els[0]).toMatchObject({ id: "root", label: "Tarja", start: 0, duration: 1.5 });
    expect(els.find((e) => e.label === "Som")).toMatchObject({ kind: "visual", start: 10 / 30, code: { file: "src/Tarja.tsx", line: 12 } });
    expect(els.find((e) => e.label === "Som")!.readOnly).toBeUndefined();
    expect(els.find((e) => e.label === "<AbsoluteFill>")!.readOnly).toBe(t("remotionSeq.readOnly"));
    const audio = els.find((e) => e.kind === "audio")!;
    expect(audio).toMatchObject({ src: "public/bip.mp3", volume: 0.5, code: { file: "src/Tarja.tsx", line: 13 } });
    expect(audio.start).toBeCloseTo(10 / 30, 3);
    const tweens = els.flatMap((e) => e.tweens);
    expect(tweens).toHaveLength(1);
    expect(tweens[0]).toMatchObject({ method: "interpolate", props: ["x"], start: 0, duration: 0.5, editable: true, fromProperties: { x: -360 }, properties: { x: 0 }, code: { file: "src/Tarja.tsx", line: 6 } });
    expect(tweens[0].keyframes).toEqual([{ time: 0, values: { x: -360 } }, { time: 0.5, values: { x: 0 } }]);
    expect(tweens[0].reason).toBeUndefined();
    // The code editor lists the TSX files.
    const files = (await (await fetch(`${srv.url}/api/sequence/${assetId}/files`)).json()) as { entry: string; files: { path: string }[] };
    expect(files.entry).toBe("src/index.ts");
    expect(files.files.map((f) => f.path)).toEqual(expect.arrayContaining(["src/index.ts", "src/Tarja.tsx", "src/Root.tsx", "remotion.chris.json"]));

    await page.evaluate(() => window.chrisCut.seek(0));
    await openSequence(page, clipId);
    expect(await page.locator(".tl.seq .seq-el.seq-audio").count()).toBe(1);
    await page.waitForSelector(".seq-audio .tl-wave", { timeout: 15000 });
    const kfs = page.locator(".seq-tween:not(.ro) .seq-kf");
    expect(await kfs.count()).toBe(2);
    // The Remotion page plays on the sequence clock.
    await page.waitForFunction(() => !!(document.querySelector<HTMLIFrameElement>(".live-comp")?.contentWindow as unknown as { __player?: { play?: unknown } })?.__player?.play);
    await page.evaluate(() => window.chrisCut.sequence.play());
    await page.waitForFunction(() => window.chrisCut.sequence.state.time > 0.3, null, { timeout: 10000 });
    await page.evaluate(() => window.chrisCut.sequence.stopPlayback());
    await page.evaluate(() => window.chrisCut.sequence.seek(1.2));
    const x = await page.evaluate(() => {
      const d = document.querySelector<HTMLIFrameElement>(".live-comp")!.contentDocument!;
      return [...d.querySelectorAll<HTMLElement>("div")].find((e) => e.style.translate)?.style.translate;
    });
    expect(x).toMatch(/^0px( 0px)?$/);
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => !window.chrisCut.sequence.isOpen);
  });

  it("editing the sequence writes the code: move a <Sequence>, a keyframe's time and value, the volume; 409 when stale; locked parts refused", async () => {
    const tsx = path.join(dir, "animacoes", "tarja-rm", "src", "Tarja.tsx");
    const original = await readFile(tsx, "utf8");
    const get = async () => (await (await fetch(`${srv.url}/api/sequence/${assetId}`)).json()) as { hash: string; model: SequenceModel };
    const op = async (hash: string, o: unknown) => {
      const r = await fetch(`${srv.url}/api/sequence/${assetId}/op`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ hash, op: o }) });
      return { status: r.status, body: (await r.json()) as { hash: string; error?: string; model: SequenceModel; files: { path: string; before: string; after: string }[] } };
    };
    try {
      let cur = await get();
      const som = cur.model.elements.find((e) => e.label === "Som")!;
      const audio = cur.model.elements.find((e) => e.kind === "audio")!;
      const tw = cur.model.elements.flatMap((e) => e.tweens)[0];
      // Move "Som" to 0.5 s (frame 15): only `from` changes.
      let r = await op(cur.hash, { op: "timing", element: som.id, start: 0.5 });
      expect(r.status).toBe(200);
      expect(r.body.files.map((f) => f.path)).toEqual(["src/Tarja.tsx"]);
      expect(await readFile(tsx, "utf8")).toBe(original.replace("<Sequence from={10}", "<Sequence from={15}"));
      expect(r.body.model.elements.find((e) => e.id === som.id)!.start).toBeCloseTo(0.5, 5);
      expect(r.body.hash).not.toBe(cur.hash);
      // The old version is stale now.
      expect((await op(cur.hash, { op: "timing", element: som.id, start: 0.6 })).status).toBe(409);
      // The second keyframe from frame 15 to 20, the first value from -360 to -200, the volume to 0.8.
      cur = await get();
      expect(cur.model.elements.find((e) => e.label === "Som")!.start).toBeCloseTo(0.5, 5);
      r = await op(cur.hash, { op: "move-keyframe", element: tw.targets[0], from: 0.5, to: 20 / 30 });
      expect(r.status).toBe(200);
      r = await op(r.body.hash, { op: "code-value", tween: tw.id, index: 0, value: -200 });
      expect(r.status).toBe(200);
      r = await op(r.body.hash, { op: "media", element: audio.id, volume: 0.8 });
      expect(r.status).toBe(200);
      const now = await readFile(tsx, "utf8");
      expect(now).toContain("interpolate(frame, [0, 20], [-200, 0], { extrapolateRight: \"clamp\" })");
      expect(now).toContain('<Audio src={staticFile("bip.mp3")} volume={0.8} />');
      // Nothing else in the file moved.
      expect(now.replace("[0, 20], [-200, 0]", "[0, 15], [-360, 0]").replace("volume={0.8}", "volume={0.5}").replace("from={15}", "from={10}")).toBe(original);
      // Locked: the root and <AbsoluteFill>; an <Audio> cannot be moved (its <Sequence> can).
      const fill = cur.model.elements.find((e) => e.label === "<AbsoluteFill>")!;
      for (const [o, msg] of [
        [{ op: "timing", element: fill.id, start: 1 }, t("remotionEdit.notEditable")],
        [{ op: "timing", element: audio.id, start: 1 }, t("remotionEdit.onlySequence")],
        [{ op: "remove-keyframe", element: tw.targets[0], time: 0 }, t("remotionEdit.twoKeyframes")],
      ] as const) {
        const x = await op(r.body.hash, o);
        expect(x.status).toBe(422);
        expect(x.body.error).toBe(msg);
      }
      // The live page and the next probe follow the code.
      cur = await get();
      expect(cur.model.elements.flatMap((e) => e.tweens)[0].keyframes).toEqual([{ time: 0, values: { x: -200 } }, { time: 20 / 30, values: { x: 0 } }]);
      expect(cur.model.elements.find((e) => e.kind === "audio")!.volume).toBe(0.8);
    } finally {
      await writeFile(tsx, original);
    }
  });

  it("more code edits: the <Sequence>'s style (position, opacity), a new keyframe, the layer order", async () => {
    const tsx = path.join(dir, "animacoes", "tarja-rm", "src", "Tarja.tsx");
    const original = await readFile(tsx, "utf8");
    const get = async () => (await (await fetch(`${srv.url}/api/sequence/${assetId}`)).json()) as { hash: string; model: SequenceModel };
    const op = async (hash: string, o: unknown) => {
      const r = await fetch(`${srv.url}/api/sequence/${assetId}/op`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ hash, op: o }) });
      return { status: r.status, body: (await r.json()) as { hash: string; error?: string; model: SequenceModel } };
    };
    try {
      let cur = await get();
      const som = cur.model.elements.find((e) => e.label === "Som")!;
      expect(som.codeStyle).toBe(true);
      expect(som.base).toMatchObject({ x: 0, y: 0, scale: 1, rotation: 0, opacity: 1 });
      expect(cur.model.elements.find((e) => e.label === "<AbsoluteFill>")!.codeStyle).toBeFalsy();
      let r = await op(cur.hash, { op: "base", element: som.id, values: { x: 10, opacity: 0.5 } });
      expect(r.status).toBe(200);
      expect(await readFile(tsx, "utf8")).toContain('<Sequence style={{ translate: "10px 0px", opacity: 0.5 }} from={10} name="Som">');
      r = await op(r.body.hash, { op: "base", element: som.id, values: { rotation: 15 } });
      expect(await readFile(tsx, "utf8")).toContain('style={{ translate: "10px 0px", opacity: 0.5, rotate: "15deg" }}');
      cur = await get();
      expect(cur.model.elements.find((e) => e.label === "Som")!.base).toMatchObject({ x: 10, opacity: 0.5, rotation: 15 });
      // A keyframe at 0.2 s (frame 6) with the value it has there.
      const tw = cur.model.elements.flatMap((e) => e.tweens)[0];
      r = await op(cur.hash, { op: "code-keyframe", tween: tw.id, time: 0.2 });
      expect(r.status).toBe(200);
      expect(await readFile(tsx, "utf8")).toContain("interpolate(frame, [0, 6, 15], [-360, -216, 0],");
      expect(r.body.model.elements.flatMap((e) => e.tweens)[0].keyframes).toHaveLength(3);
      expect((await op(r.body.hash, { op: "code-keyframe", tween: tw.id, time: 0.2 })).body.error).toBe(t("remotionEdit.kfExists"));
      // Layer order: a second <Sequence> after "Som"; "Som" goes up (after it in the code), then there is nothing above.
      await writeFile(tsx, original.replace("      </Sequence>\n", '      </Sequence>\n      <Sequence from={0} name="Fundo" />\n'));
      cur = await get();
      const s2 = cur.model.elements.find((e) => e.label === "Som")!;
      const fundo = cur.model.elements.find((e) => e.label === "Fundo")!;
      expect(fundo.track).toBeGreaterThan(s2.track);
      r = await op(cur.hash, { op: "track", element: s2.id, track: s2.track + 1 });
      expect(r.status).toBe(200);
      const swapped = await readFile(tsx, "utf8");
      expect(swapped.indexOf('name="Fundo"')).toBeLessThan(swapped.indexOf('name="Som"'));
      expect(swapped).toContain('<Sequence from={0} name="Fundo" />\n      <Sequence from={10} name="Som">\n        <Audio');
      cur = await get();
      const up = cur.model.elements.find((e) => e.label === "Som")!;
      expect(up.track).toBeGreaterThan(cur.model.elements.find((e) => e.label === "Fundo")!.track);
      expect((await op(cur.hash, { op: "track", element: up.id, track: up.track + 1 })).body.error).toBe(t("remotionEdit.noLayer"));
    } finally {
      await writeFile(tsx, original);
    }
  });

  it("structure in the code: hide and show a <Sequence>, mute its <Audio>, duplicate and delete; no split, no lane order", async () => {
    const tsx = path.join(dir, "animacoes", "tarja-rm", "src", "Tarja.tsx");
    const original = await readFile(tsx, "utf8");
    const get = async () => (await (await fetch(`${srv.url}/api/sequence/${assetId}`)).json()) as { hash: string; model: SequenceModel };
    const op = async (hash: string, o: unknown) => {
      const r = await fetch(`${srv.url}/api/sequence/${assetId}/op`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ hash, op: o }) });
      return { status: r.status, body: (await r.json()) as { hash: string; error?: string; model: SequenceModel } };
    };
    try {
      let cur = await get();
      const som = cur.model.elements.find((e) => e.label === "Som")!;
      let r = await op(cur.hash, { op: "hide", element: som.id, hidden: true });
      expect(r.status).toBe(200);
      expect(await readFile(tsx, "utf8")).toContain('<Sequence style={{ display: "none" }} from={10} name="Som">');
      cur = await get();
      expect(cur.model.elements.find((e) => e.label === "Som")!.hidden).toBe(true);
      r = await op(cur.hash, { op: "hide", element: som.id, hidden: false });
      expect(r.status).toBe(200);
      expect(await readFile(tsx, "utf8")).toBe(original);
      // The <Audio>: muted in the code, silent in the probe's sound.
      cur = await get();
      const audio = cur.model.elements.find((e) => e.kind === "audio")!;
      r = await op(cur.hash, { op: "mute", element: audio.id, muted: true });
      expect(r.status).toBe(200);
      expect(await readFile(tsx, "utf8")).toContain('<Audio muted src={staticFile("bip.mp3")} volume={0.5} />');
      cur = await get();
      expect(cur.model.elements.find((e) => e.kind === "audio")!.muted).toBe(true);
      r = await op(cur.hash, { op: "mute", element: audio.id, muted: false });
      expect(await readFile(tsx, "utf8")).toBe(original);
      // Duplicate: the same JSX twice; delete takes one away.
      cur = await get();
      r = await op(cur.hash, { op: "duplicate", element: cur.model.elements.find((e) => e.label === "Som")!.id });
      expect(r.status).toBe(200);
      expect((await readFile(tsx, "utf8")).split('name="Som"').length - 1).toBe(2);
      cur = await get();
      expect(cur.model.elements.filter((e) => e.label === "Som")).toHaveLength(2);
      r = await op(cur.hash, { op: "delete", element: cur.model.elements.filter((e) => e.label === "Som")[1].id });
      expect(r.status).toBe(200);
      expect((await readFile(tsx, "utf8")).split('name="Som"').length - 1).toBe(1);
      cur = await get();
      r = await op(cur.hash, { op: "delete", element: cur.model.elements.find((e) => e.label === "Som")!.id });
      expect(r.status).toBe(200);
      expect(await readFile(tsx, "utf8")).not.toContain("<Sequence");
      cur = await get();
      expect(cur.model.elements.find((e) => e.label === "Som")).toBeUndefined();
      expect((await op(cur.hash, { op: "split", element: cur.model.elements[0].id, time: 0.1 })).body.error).toBe(t("remotionEdit.noSplit"));
      expect((await op(cur.hash, { op: "layer-order", order: [0] })).body.error).toBe(t("remotionEdit.notEditable"));
    } finally {
      await writeFile(tsx, original);
    }
  });

  it("style animations: a keyframe turns x into an interpolate() in the style, more keyframes, the dissolves; moving and trimming carry them", async () => {
    const tsx = path.join(dir, "animacoes", "tarja-rm", "src", "Tarja.tsx");
    const original = await readFile(tsx, "utf8");
    const get = async () => (await (await fetch(`${srv.url}/api/sequence/${assetId}`)).json()) as { hash: string; model: SequenceModel };
    const op = async (hash: string, o: unknown) => {
      const r = await fetch(`${srv.url}/api/sequence/${assetId}/op`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ hash, op: o }) });
      const body = (await r.json()) as { hash: string; error?: string; model: SequenceModel };
      expect(body.error).toBeUndefined();
      return body;
    };
    const C = '{ extrapolateLeft: "clamp", extrapolateRight: "clamp" }';
    const som = async () => {
      const cur = await get();
      return { cur, e: cur.model.elements.find((e) => e.label === "Som")! };
    };
    try {
      let { cur, e } = await som();
      // Stopwatch at 0.5 s (frame 15): x is animated from there to the end of "Som" (frame 45), same value.
      let r = await op(cur.hash, { op: "keyframe", element: e.id, time: 0.5, values: { x: 0 } });
      expect(await readFile(tsx, "utf8")).toContain(`<Sequence style={{ translate: \`\${interpolate(frame, [15, 45], [0, 0], ${C})}px 0px\` }} from={10} name="Som">`);
      r = await op(r.hash, { op: "props", element: e.id, time: 1, values: { x: 100 } });
      expect(await readFile(tsx, "utf8")).toContain(`interpolate(frame, [15, 30, 45], [0, 100, 0], ${C})}px 0px`);
      ({ cur, e } = await som());
      const tx = e.tweens.find((x) => x.props[0] === "x")!;
      expect(tx.editable).toBe(true);
      expect(tx.keyframes).toEqual([
        { time: 0.5, values: { x: 0 } },
        { time: 1, values: { x: 100 } },
        { time: 1.5, values: { x: 0 } },
      ]);
      // Moving "Som" by 5 frames moves its style keyframes with it.
      r = await op(cur.hash, { op: "timing", element: e.id, start: 0.5 });
      expect(await readFile(tsx, "utf8")).toContain(`[20, 35, 50], [0, 100, 0]`);
      // Dissolves: 0.2 s in, 0.1 s out, in the opacity ("Som" has no durationInFrames: it ends with the composition, frame 45).
      r = await op(r.hash, { op: "dissolve", element: e.id, edge: "in", duration: 0.2 });
      r = await op(r.hash, { op: "dissolve", element: e.id, edge: "out", duration: 0.1 });
      expect(await readFile(tsx, "utf8")).toContain(`opacity: interpolate(frame, [15, 21], [0, 1], ${C}) /* dissolve in */ * interpolate(frame, [42, 45], [1, 0], ${C}) /* dissolve out */`);
      ({ cur, e } = await som());
      expect(e.dissolve.in?.duration).toBeCloseTo(0.2, 5);
      expect(e.dissolve.out?.duration).toBeCloseTo(0.1, 5);
      expect(e.tweens.filter((x) => x.dissolve).map((x) => x.dissolve).sort()).toEqual(["in", "out"]);
      // Trimming to 0.8 s (frame 39): the dissolve out follows the end; the x keyframes stay.
      r = await op(cur.hash, { op: "timing", element: e.id, duration: 0.8 });
      let now = await readFile(tsx, "utf8");
      expect(now).toContain("durationInFrames={24}");
      expect(now).toContain(`interpolate(frame, [36, 39], [1, 0], ${C}) /* dissolve out */`);
      expect(now).toContain("[20, 35, 50], [0, 100, 0]");
      r = await op(r.hash, { op: "dissolve", element: e.id, edge: "in", duration: null });
      expect(await readFile(tsx, "utf8")).toContain(`opacity: interpolate(frame, [36, 39], [1, 0], ${C}) /* dissolve out */ }}`);
      // Removing keyframes: down to two, then the last pair becomes a fixed value.
      ({ cur, e } = await som());
      r = await op(cur.hash, { op: "remove-keyframe", element: e.id, time: 35 / 30, props: ["x"] });
      expect(await readFile(tsx, "utf8")).toContain("[20, 50], [0, 0]");
      r = await op(r.hash, { op: "remove-keyframe", element: e.id, time: 20 / 30, props: ["x", "y"] });
      now = await readFile(tsx, "utf8");
      expect(now).toContain('style={{ translate: "0px 0px", opacity:');
      expect(now).not.toContain("[20, 50]");
      ({ cur, e } = await som());
      expect(e.tweens.filter((x) => x.props[0] === "x")).toEqual([]);
      expect(e.base.x).toBe(0);
    } finally {
      await writeFile(tsx, original);
    }
  });

  it("crop inside the animation: the edges go to the <Sequence>'s style as CSS variables (fixed or interpolate()), with the mask once", async () => {
    const tsx = path.join(dir, "animacoes", "tarja-rm", "src", "Tarja.tsx");
    const original = await readFile(tsx, "utf8");
    const get = async () => (await (await fetch(`${srv.url}/api/sequence/${assetId}`)).json()) as { hash: string; model: SequenceModel };
    const op = async (hash: string, o: unknown) => {
      const r = await fetch(`${srv.url}/api/sequence/${assetId}/op`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ hash, op: o }) });
      const body = (await r.json()) as { hash: string; error?: string; model: SequenceModel };
      expect(body.error).toBeUndefined();
      return body;
    };
    const C = '{ extrapolateLeft: "clamp", extrapolateRight: "clamp" }';
    try {
      let cur = await get();
      let e = cur.model.elements.find((x) => x.label === "Som")!;
      // A fixed value: the variable and the mask that reads it.
      let r = await op(cur.hash, { op: "props", element: e.id, time: 0.5, values: { "--crop-left": 20 } });
      let now = await readFile(tsx, "utf8");
      expect(now).toContain('"--crop-left": 20, maskImage: "linear-gradient(to right, #0000 calc(var(--crop-left, 0) * 1%)');
      expect(now).toContain('maskComposite: "intersect", maskRepeat: "no-repeat"');
      // Stopwatch on the top edge, then a second keyframe: an interpolate() of its own; the mask is not added again.
      r = await op(r.hash, { op: "keyframe", element: e.id, time: 0.5, values: { "--crop-top": 0 } });
      r = await op(r.hash, { op: "props", element: e.id, time: 1, values: { "--crop-top": 40 } });
      now = await readFile(tsx, "utf8");
      expect(now).toContain(`"--crop-top": interpolate(frame, [15, 30, 45], [0, 40, 0], ${C})`);
      expect(now.split("maskImage").length - 1).toBe(1);
      // Out of range is clamped (edges 0–100 %).
      r = await op(r.hash, { op: "props", element: e.id, time: 0.5, values: { "--crop-left": 140 } });
      expect(await readFile(tsx, "utf8")).toContain('"--crop-left": 100,');
      cur = await get();
      e = cur.model.elements.find((x) => x.label === "Som")!;
      expect(e.base["--crop-left"]).toBe(100);
      const top = e.tweens.find((x) => x.props[0] === "--crop-top")!;
      expect(top.editable).toBe(true);
      expect(top.keyframes.map((k) => [k.time, k.values["--crop-top"]])).toEqual([
        [0.5, 0],
        [1, 40],
        [1.5, 0],
      ]);
      // The last two keyframes removed: back to a fixed value.
      r = await op(cur.hash, { op: "remove-keyframe", element: e.id, time: 1, props: ["--crop-top"] });
      r = await op(r.hash, { op: "remove-keyframe", element: e.id, time: 0.5, props: ["--crop-top"] });
      expect(await readFile(tsx, "utf8")).toContain('"--crop-top": 0 }}');
    } finally {
      await writeFile(tsx, original);
    }
  });

  it("sound: the <Audio>'s volume and fades go to the code and, through the probe, to the mixer; trimBefore for where the file starts", async () => {
    const tsx = path.join(dir, "animacoes", "tarja-rm", "src", "Tarja.tsx");
    const original = await readFile(tsx, "utf8");
    const get = async () => (await (await fetch(`${srv.url}/api/sequence/${assetId}`)).json()) as { hash: string; model: SequenceModel };
    const op = async (hash: string, o: unknown) => {
      const r = await fetch(`${srv.url}/api/sequence/${assetId}/op`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ hash, op: o }) });
      const body = (await r.json()) as { hash: string; error?: string; model: SequenceModel };
      expect(body.error).toBeUndefined();
      return body;
    };
    const sound = async () => (await snap()).media[assetId]?.sounds?.[0];
    try {
      // The volume written in the code (0.5) is what the mixer plays now.
      await expect.poll(async () => (await sound())?.volume, { timeout: 30000 }).toBe(0.5);
      let cur = await get();
      const audio = cur.model.elements.find((e) => e.kind === "audio")!;
      expect(audio.volume).toBe(0.5);
      const len = Math.round((audio.duration ?? 0) * 30);
      let r = await op(cur.hash, { op: "media", element: audio.id, fadeIn: 0.1, fadeOut: 0.2 });
      expect(await readFile(tsx, "utf8")).toContain(`<Audio src={staticFile("bip.mp3")} volume={(f) => interpolate(f, [0, 3, ${len - 6}, ${len}], [0, 0.5, 0.5, 0], { extrapolateLeft: "clamp", extrapolateRight: "clamp" })} />`);
      r = await op(r.hash, { op: "media", element: audio.id, volume: 0.8 });
      expect(await readFile(tsx, "utf8")).toContain(`[0, 0.8, 0.8, 0]`);
      cur = await get();
      const a2 = cur.model.elements.find((e) => e.kind === "audio")!;
      expect(a2.volume).toBe(0.8);
      expect(a2.fadeIn).toBeCloseTo(0.1, 5);
      expect(a2.fadeOut).toBeCloseTo(0.2, 5);
      // The probe reads the volume the <audio> had on each frame: level and ramps.
      await expect.poll(async () => (await sound())?.volume, { timeout: 30000 }).toBe(0.8);
      const s = (await sound())!;
      expect(s.fadeIn).toBeCloseTo(0.1, 2);
      expect(s.fadeOut).toBeCloseTo(0.2, 2);
      // No fades and volume 1: the prop goes away; where the file starts is trimBefore.
      r = await op(r.hash, { op: "media", element: audio.id, volume: 1, fadeIn: 0, fadeOut: 0 });
      r = await op(r.hash, { op: "media", element: audio.id, mediaStart: 0.1 });
      expect(await readFile(tsx, "utf8")).toContain('<Audio trimBefore={3} src={staticFile("bip.mp3")} />');
    } finally {
      await writeFile(tsx, original);
    }
  });

  it("text: a literal text in the JSX is edited in place; a prop shown as {nome} edits the default in the <Composition>", async () => {
    const tsx = path.join(dir, "animacoes", "tarja-rm", "src", "Tarja.tsx");
    const root = path.join(dir, "animacoes", "tarja-rm", "src", "Root.tsx");
    const [original, originalRoot] = [await readFile(tsx, "utf8"), await readFile(root, "utf8")];
    const get = async () => (await (await fetch(`${srv.url}/api/sequence/${assetId}`)).json()) as { hash: string; model: SequenceModel };
    const op = async (hash: string, o: unknown) => {
      const r = await fetch(`${srv.url}/api/sequence/${assetId}/op`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ hash, op: o }) });
      return (await r.json()) as { hash: string; error?: string; model: SequenceModel };
    };
    try {
      let cur = await get();
      const fill = cur.model.elements.find((e) => e.label === "<AbsoluteFill>")!;
      expect(fill.variable).toBe("nome");
      expect(cur.model.variables.find((v) => v.id === "nome")?.default).toBe("Ana Souza");
      expect(cur.model.composition.code).toEqual({ file: "src/Root.tsx", line: 18, column: 4 });
      let r = await op(cur.hash, { op: "variable", id: "nome", value: "Bia Lima" });
      expect(r.error).toBeUndefined();
      expect(await readFile(root, "utf8")).toBe(originalRoot.replace('defaultProps={{ nome: "Ana Souza"', 'defaultProps={{ nome: "Bia Lima"'));
      // A literal text inside "Som" (the <Audio> has none).
      await writeFile(tsx, original.replace('<Audio src={staticFile("bip.mp3")} volume={0.5} />', '<h1>Olá</h1>\n        <Audio src={staticFile("bip.mp3")} volume={0.5} />'));
      cur = await get();
      const som = cur.model.elements.find((e) => e.label === "Som")!;
      expect(som.text).toBe("Olá");
      r = await op(cur.hash, { op: "text", element: som.id, text: "Olá, mundo" });
      expect(await readFile(tsx, "utf8")).toContain("<h1>Olá, mundo</h1>");
      r = await op(r.hash, { op: "text", element: som.id, text: "a {b} <c>" });
      expect(await readFile(tsx, "utf8")).toContain('<h1>{"a {b} <c>"}</h1>');
      cur = await get();
      expect(cur.model.elements.find((e) => e.label === "Som")!.text).toBe("a {b} <c>");
      expect((await op(cur.hash, { op: "bind-variable", element: som.id, id: "x" })).error).toBe(t("remotionEdit.notEditable"));
    } finally {
      await writeFile(tsx, original);
      await writeFile(root, originalRoot);
    }
  });

  it("spring(): its start (delay), end (durationInFrames) and values (from, to) are written in its config", async () => {
    const tsx = path.join(dir, "animacoes", "tarja-rm", "src", "Tarja.tsx");
    const original = await readFile(tsx, "utf8");
    const get = async () => (await (await fetch(`${srv.url}/api/sequence/${assetId}`)).json()) as { hash: string; model: SequenceModel };
    const op = async (hash: string, o: unknown) => {
      const r = await fetch(`${srv.url}/api/sequence/${assetId}/op`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ hash, op: o }) });
      return (await r.json()) as { hash: string; error?: string; model: SequenceModel };
    };
    try {
      await writeFile(
        tsx,
        original
          .replace("interpolate, staticFile", "interpolate, spring, staticFile")
          .replace("  return (", "  const pop = spring({ frame, fps: 30, delay: 5, durationInFrames: 10, from: 0, to: 1 });\n  return (")
          .replace("paddingLeft: 16 }}", "paddingLeft: 16, scale: pop }}"),
      );
      let cur = await get();
      const tw = cur.model.elements.flatMap((e) => e.tweens).find((x) => x.method === "spring")!;
      expect(tw.editable).toBe(true);
      expect(tw.keyframes.map((k) => Math.round(k.time * 30))).toEqual([5, 15]);
      const owner = tw.targets[0];
      let r = await op(cur.hash, { op: "move-keyframe", element: owner, from: 5 / 30, to: 8 / 30 });
      expect(r.error).toBeUndefined();
      expect(await readFile(tsx, "utf8")).toContain("spring({ frame, fps: 30, delay: 8, durationInFrames: 7, from: 0, to: 1 })");
      cur = await get();
      r = await op(cur.hash, { op: "move-keyframe", element: owner, from: 15 / 30, to: 20 / 30 });
      expect(await readFile(tsx, "utf8")).toContain("delay: 8, durationInFrames: 12,");
      const tw2 = (await get()).model.elements.flatMap((e) => e.tweens).find((x) => x.method === "spring")!;
      expect(tw2.keyframes.map((k) => Math.round(k.time * 30))).toEqual([8, 20]);
      r = await op(r.hash, { op: "code-value", tween: tw2.id, index: 1, value: 1.2 });
      expect(await readFile(tsx, "utf8")).toContain("from: 0, to: 1.2 })");
      expect((await op(r.hash, { op: "code-keyframe", tween: tw2.id, time: 0.5 })).error).toBe(t("remotionEdit.springTwo"));
    } finally {
      await writeFile(tsx, original);
    }
  });

  it("server: an edit's preview is built in memory (nothing written); type errors and completions of unsaved text; code that stops compiling keeps the clip's last version, with a warning", async () => {
    const tsx = path.join(dir, "animacoes", "tarja-rm", "src", "Tarja.tsx");
    const original = await readFile(tsx, "utf8");
    const post = (route: string, body: unknown) => fetch(`${srv.url}/api/sequence/${assetId}/${route}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    try {
      const cur = (await (await fetch(`${srv.url}/api/sequence/${assetId}`)).json()) as { hash: string; model: SequenceModel };
      const som = cur.model.elements.find((e) => e.label === "Som")!;
      expect(som.pageNode).toMatch(/^\.chris-seq-\d+-\d+$/);
      const r = await post("preview", { hash: cur.hash, op: { op: "timing", element: som.id, start: 0.5 } });
      expect(r.status).toBe(200);
      expect(r.headers.get("content-type")).toMatch(/javascript/);
      expect(await r.text()).toMatch(/from:\s*15\b/);
      expect(await readFile(tsx, "utf8")).toBe(original);
      expect((await post("preview", { hash: "old", op: { op: "timing", element: som.id, start: 0.5 } })).status).toBe(409);
      // Types of the text being edited (TypeScript and React's types come with the Remotion install).
      const types = async (text: string) => (await (await post("types", { path: "src/Tarja.tsx", text })).json()) as { available: boolean; diagnostics: { line: number; text: string; severity: string }[] };
      expect(await types(original)).toEqual({ available: true, diagnostics: [] });
      const bad = await types(original.replace("useCurrentFrame();", "useCurrentFrame(1);"));
      expect(bad.diagnostics).toHaveLength(1);
      expect(bad.diagnostics[0]).toMatchObject({ line: 5, severity: "error" });
      expect(bad.diagnostics[0].text).toMatch(/argument/i);
      const at = original.indexOf("interpolate(frame");
      const partial = original.slice(0, at) + "interp" + original.slice(at + "interpolate".length);
      const c = (await (await post("complete", { path: "src/Tarja.tsx", text: partial, pos: at + 6 })).json()) as { available: boolean; from: number; options: { label: string }[] };
      expect(c.available).toBe(true);
      expect(c.from).toBe(at);
      expect(c.options.map((o) => o.label)).toContain("interpolate");
      const tagAt = original.indexOf("<Sequence") + "<Sequence".length;
      const props = (await (await post("complete", { path: "src/Tarja.tsx", text: original.slice(0, tagAt) + " dur" + original.slice(tagAt), pos: tagAt + 4 })).json()) as { options: { label: string }[] };
      expect(props.options.map((o) => o.label)).toContain("durationInFrames");
      expect((await post("types", { path: "../fora.tsx", text: "" })).status).toBe(400);
      // Code that does not compile: the clip keeps the version that did, with a warning on it.
      const before = (await snap()).media[assetId]!;
      await writeFile(tsx, original.replace("const frame = useCurrentFrame();", "const frame = useCurrentFrame(;"));
      await expect.poll(async () => (await snap()).media[assetId]?.hyperframes?.codeError, { timeout: 30000 }).toMatch(/Tarja\.tsx/);
      const s = await snap();
      expect(s.missing).not.toContain(assetId);
      expect(s.media[assetId]!.hyperframes!.key).toBe(before.hyperframes!.key);
      await page.waitForSelector(`[data-clip="${clipId}"].tl-code-error`, { timeout: 10000 });
      await writeFile(tsx, original);
      await expect.poll(async () => (await snap()).media[assetId]?.hyperframes?.codeError, { timeout: 30000 }).toBeUndefined();
      await page.waitForSelector(`[data-clip="${clipId}"]:not(.tl-code-error)`, { timeout: 10000 });
    } finally {
      await writeFile(tsx, original);
    }
  });

  it("the preview: a click selects the <Sequence> drawn there, dragging it shows at once and the release writes it; a timeline drag shows live; 'Ver no código'; type warnings and completions while typing", async () => {
    const tsx = path.join(dir, "animacoes", "tarja-rm", "src", "Tarja.tsx");
    const original = await readFile(tsx, "utf8");
    const withBox = original.replace('      <Sequence from={10} name="Som">', '      <Sequence from={0} name="Caixa">\n        <div style={{ position: "absolute", left: 100, top: 200, width: 100, height: 100, background: "#0000ff" }} />\n      </Sequence>\n      <Sequence from={10} name="Som">');
    expect(withBox).not.toBe(original);
    const liveDoc = <T>(fn: string) => page.evaluate(`(${fn})(document.querySelector(".live-comp").contentDocument)`) as Promise<T>;
    const blueBox = () => liveDoc<boolean>(`(d) => [...d.querySelectorAll("div")].some((x) => x.style.background.includes("0, 0, 255") && x.getBoundingClientRect().width > 0)`);
    const seq = () => page.evaluate(() => {
      const s = window.chrisCut.sequence as unknown as { cur: { model: SequenceModel }; busy: number; pps: number };
      return { model: s.cur.model, busy: s.busy, pps: s.pps };
    });
    await writeFile(tsx, withBox);
    page.on("dialog", (d) => void d.accept());
    try {
      await page.evaluate(() => window.chrisCut.seek(0.6));
      await openSequence(page, clipId);
      await expect.poll(async () => (await seq()).model.elements.some((e) => e.label === "Caixa"), { timeout: 20000 }).toBe(true);
      const caixa = (await seq()).model.elements.find((e) => e.label === "Caixa")!;
      expect(caixa.pageNode).toBeTruthy();
      await page.evaluate(() => window.chrisCut.sequence.seek(0.2));
      await expect.poll(() => liveDoc<boolean>(`(d) => !!d.querySelector(${JSON.stringify(caixa.pageNode)})`), { timeout: 15000 }).toBe(true);
      // A click on the box selects its <Sequence>; the handles go around it.
      const frame = (await page.locator(".seq-frame").boundingBox())!;
      const k = frame.width / 360;
      const cx = frame.x + 150 * k;
      const cy = frame.y + 250 * k;
      await page.mouse.click(cx, cy);
      await expect.poll(() => page.evaluate(() => (window.chrisCut.sequence.state.selection as { element?: string } | null)?.element)).toBe(caixa.id);
      await page.waitForSelector(".seq-handles .sel-box", { state: "visible" });
      const sel = (await page.locator(".seq-handles .sel-box").boundingBox())!;
      expect(Math.abs(sel.x + sel.width / 2 - cx)).toBeLessThan(3);
      expect(Math.abs(sel.width - 100 * k)).toBeLessThan(3);
      // Dragging: the node moves at once (nothing written yet); the release writes the translate.
      await page.mouse.move(cx, cy);
      await page.mouse.down();
      await page.mouse.move(cx + 20 * k, cy, { steps: 3 });
      await page.mouse.move(cx + 40 * k, cy, { steps: 3 });
      expect(await liveDoc<string>(`(d) => d.querySelector(${JSON.stringify(caixa.pageNode)}).style.translate`)).toMatch(/^40px( 0px)?$/);
      expect(await readFile(tsx, "utf8")).toBe(withBox);
      await page.mouse.up();
      await expect.poll(() => readFile(tsx, "utf8"), { timeout: 15000 }).toContain('<Sequence style={{ translate: "40px 0px" }} from={0} name="Caixa">');
      await page.waitForFunction(() => !(window.chrisCut.sequence as unknown as { busy: number }).busy);
      // A timeline drag: the page runs the edit built in memory while dragging (the box starts later, so at 0.1 s it is gone).
      await page.evaluate(() => window.chrisCut.sequence.seek(0.1));
      await expect.poll(blueBox, { timeout: 15000 }).toBe(true);
      const written = await readFile(tsx, "utf8");
      const bar = (await page.locator(`.seq-el[data-el="${caixa.id}"]`).boundingBox())!;
      const { pps } = await seq();
      await page.mouse.move(bar.x + 20, bar.y + bar.height / 2);
      await page.mouse.down();
      await page.mouse.move(bar.x + 20 + 0.15 * pps, bar.y + bar.height / 2, { steps: 3 });
      await page.mouse.move(bar.x + 20 + 0.3 * pps, bar.y + bar.height / 2, { steps: 3 });
      await expect.poll(blueBox, { timeout: 15000 }).toBe(false);
      expect(await readFile(tsx, "utf8")).toBe(written);
      await page.mouse.up();
      await expect.poll(async () => Number((await readFile(tsx, "utf8")).match(/from=\{(\d+)\} name="Caixa"/)?.[1] ?? 0), { timeout: 15000 }).toBeGreaterThan(4);
      await page.waitForFunction(() => !(window.chrisCut.sequence as unknown as { busy: number }).busy);
      // "Ver no código": the code panel opens at the <Sequence>'s line.
      await page.locator(`.seq-el[data-el="${caixa.id}"]`).click({ position: { x: 30, y: 8 } });
      await page.locator(".seq-insp .rm-code .rm-show-code").click();
      await page.waitForSelector(".code-pane:not([hidden]) .cm-content");
      await expect.poll(() => page.locator(".code-pane .cm-activeLine").first().textContent(), { timeout: 10000 }).toContain('name="Caixa"');
      // A type error is a warning as soon as it is typed (not saved); completions come from TypeScript.
      await page.locator(".code-pane .cm-content").click();
      await page.keyboard.press("Control+Home");
      await page.keyboard.press("Control+f");
      await page.locator(".cm-search input[name=search]").fill("useCurrentFrame();");
      await page.locator(".cm-search input[name=search]").press("Enter");
      await page.keyboard.press("Escape");
      await page.keyboard.insertText("useCurrentFrame(1);");
      await page.waitForSelector(".code-pane .cm-lint-marker-warning", { timeout: 20000 });
      await page.keyboard.press("End");
      await page.keyboard.press("Enter");
      await page.keyboard.type("const z = interp");
      await page.waitForSelector(".cm-tooltip-autocomplete", { timeout: 15000 });
      expect(await page.locator(".cm-tooltip-autocomplete").textContent()).toContain("interpolate");
      await page.keyboard.press("Escape");
      expect(await readFile(tsx, "utf8")).not.toContain("useCurrentFrame(1)");
    } finally {
      await page.evaluate(() => window.chrisCut.sequence.close());
      await page.waitForFunction(() => !window.chrisCut.sequence.isOpen);
      await writeFile(tsx, original);
    }
  });

  it("a compile error: /build gives the file and line, the live page keeps the last version that compiled", async () => {
    const tsx = path.join(dir, "animacoes", "tarja-rm", "src", "Tarja.tsx");
    const original = await readFile(tsx, "utf8");
    type Build = { hash: string; bundle: string; errors: { path: string | null; line: number; column: number; text: string }[] };
    const build = async () => (await (await fetch(`${srv.url}/api/sequence/${assetId}/build`)).json()) as Build;
    try {
      const ok = await build();
      expect(ok.errors).toEqual([]);
      const good = await (await fetch(srv.url + ok.bundle)).text();
      await writeFile(tsx, original.replace("const frame = useCurrentFrame();", "const frame = useCurrentFrame(;"));
      const bad = await build();
      expect(bad.hash).not.toBe(ok.hash);
      expect(bad.errors.length).toBeGreaterThan(0);
      expect(bad.errors[0]).toMatchObject({ path: "src/Tarja.tsx", line: 5 });
      // The page asks for the new key and still gets the old code.
      const r = await fetch(srv.url + bad.bundle);
      expect(r.status).toBe(200);
      expect(await r.text()).toBe(good);
      // A file caught mid-write (empty): refused, not compiled to a component that is undefined.
      await writeFile(tsx, "");
      const empty = await build();
      expect(empty.errors[0]).toMatchObject({ text: t("remotion.emptyFile", { file: "Tarja.tsx" }) });
      expect(await (await fetch(srv.url + empty.bundle)).text()).toBe(good);
    } finally {
      await writeFile(tsx, original);
    }
  });

  it("in the editor: the inspector writes a keyframe value to the code, and undo puts the code back", async () => {
    const tsx = path.join(dir, "animacoes", "tarja-rm", "src", "Tarja.tsx");
    const original = await readFile(tsx, "utf8");
    await page.evaluate(() => window.chrisCut.seek(0));
    await openSequence(page, clipId);
    // The element the interpolate() runs in.
    const owner = await page.evaluate(() => {
      const m = (window.chrisCut.sequence as unknown as { cur: { model: SequenceModel } }).cur.model;
      return m.elements.find((e) => e.tweens.length)!.id;
    });
    await page.locator(`.seq-el[data-el="${owner}"]`).click({ position: { x: 30, y: 8 } });
    const value = page.locator('.seq-insp .rm-kf[data-kf="0"] .sc-in').nth(1);
    await value.waitFor();
    await value.click();
    await value.fill("-100");
    await value.press("Enter");
    await expect.poll(() => readFile(tsx, "utf8"), { timeout: 15000 }).toContain("[0, 15], [-100, 0]");
    await page.waitForFunction(() => !(window.chrisCut.sequence as unknown as { busy: number }).busy);
    await page.locator(".tl.seq").click({ position: { x: 5, y: 5 } }).catch(() => {});
    await page.keyboard.press("Control+z");
    await expect.poll(() => readFile(tsx, "utf8"), { timeout: 15000 }).toBe(original);
    await page.evaluate(() => window.chrisCut.sequence.close());
    await page.waitForFunction(() => !window.chrisCut.sequence.isOpen);
  });

  it("crop on the preview of a <Sequence>: handles over it; dragging the right edge and Enter write --crop-right in its style; undo puts the code back", async () => {
    const tsx = path.join(dir, "animacoes", "tarja-rm", "src", "Tarja.tsx");
    const original = await readFile(tsx, "utf8");
    await page.evaluate(() => window.chrisCut.seek(1));
    await openSequence(page, clipId);
    const id = await page.evaluate(() => {
      const m = (window.chrisCut.sequence as unknown as { cur: { model: SequenceModel } }).cur.model;
      return m.elements.find((e) => e.codeStyle && e.pageNode && e.start <= 1 && 1 < e.start + (e.duration ?? 99))!.id;
    });
    await page.locator(`.seq-el[data-el="${id}"]`).click({ position: { x: 30, y: 8 } });
    try {
      // The playhead is before the element: the button goes to where it shows.
      await page.evaluate(() => window.chrisCut.sequence.seek(0));
      await page.locator(".seq-insp .seq-crop .crop-on-preview").click();
      const b = page.locator(".seq-crop-layer.on .sc-box");
      await b.waitFor();
      const bb = (await b.boundingBox())!;
      const r = (await page.locator(".seq-crop-layer.on .sc-box .ch.r").boundingBox())!;
      const y = r.y + r.height / 2;
      await page.mouse.move(r.x + r.width / 2, y);
      await page.mouse.down();
      for (let i = 1; i <= 8; i++) await page.mouse.move(r.x + r.width / 2 - (bb.width * 0.3 * i) / 8, y);
      await page.mouse.up();
      await page.keyboard.press("Enter");
      await expect.poll(() => readFile(tsx, "utf8"), { timeout: 15000 }).toMatch(/"--crop-right": ?(2[89]|3[01])(\.\d)?/);
      expect(await readFile(tsx, "utf8")).toMatch(/maskImage/);
      await page.waitForFunction(() => !(window.chrisCut.sequence as unknown as { busy: number }).busy);
      await page.locator(".tl.seq").click({ position: { x: 5, y: 5 } }).catch(() => {});
      await page.keyboard.press("Control+z");
      await expect.poll(() => readFile(tsx, "utf8"), { timeout: 15000 }).toBe(original);
    } finally {
      // Only when it changed: a write starts a rebuild and a render of the clip.
      if ((await readFile(tsx, "utf8")) !== original) await writeFile(tsx, original);
      await page.evaluate(() => window.chrisCut.sequence.close());
      await page.waitForFunction(() => !window.chrisCut.sequence.isOpen);
    }
  });

  it("the code editor: saving swaps the module in the live page (no reload, same frame); a compile error is marked and the page keeps the last good code", async () => {
    const tsx = path.join(dir, "animacoes", "tarja-rm", "src", "Tarja.tsx");
    const original = await readFile(tsx, "utf8");
    const liveDoc = <T>(fn: (d: Document) => T) => page.evaluate(`(${fn.toString()})(document.querySelector(".live-comp").contentDocument)`) as Promise<T>;
    const boxWidth = () => liveDoc((d) => [...d.querySelectorAll("div")].find((x) => x.style.background && x.style.height === "100px")?.style.width ?? null);
    async function replaceInEditor(text: string, by: string) {
      await page.locator(".code-pane .cm-content").click();
      await page.keyboard.press("Control+Home");
      await page.keyboard.press("Control+f");
      const field = page.locator(".cm-search input[name=search]");
      await field.fill("");
      await field.pressSequentially(text);
      await field.press("Enter");
      await page.keyboard.press("Escape");
      // insertText: typing "(" would add the closing ")" too.
      await page.keyboard.insertText(by);
      await page.keyboard.press("Control+s");
    }
    try {
      await page.evaluate(() => window.chrisCut.seek(0.6));
      await openSequence(page, clipId);
      await expect.poll(boxWidth, { timeout: 15000 }).toBe("320px");
      await page.evaluate(() => {
        ((document.querySelector(".live-comp") as HTMLIFrameElement).contentWindow as unknown as { __same: string }).__same = "same-page";
        window.chrisCut.sequence.seek(0.4);
      });
      if (!(await page.locator(".seq-code-btn.on").count())) await page.locator(".seq-code-btn").click();
      await page.locator('.code-tab[data-path="src/Tarja.tsx"]').click();
      await page.waitForSelector(".code-pane .cm-content");
      await replaceInEditor("width: 320", "width: 321");
      await expect.poll(() => readFile(tsx, "utf8"), { timeout: 15000 }).toContain("width: 321");
      await expect.poll(boxWidth, { timeout: 15000 }).toBe("321px");
      const sameFrame = () => page.evaluate(() => ((document.querySelector(".live-comp") as HTMLIFrameElement).contentWindow as unknown as { __same?: string }).__same);
      expect(await sameFrame()).toBe("same-page");
      // The box is where frame 12 puts it (x = -360 + 360 · 12/15 = -72).
      expect(await liveDoc((d) => [...d.querySelectorAll("div")].find((x) => x.style.height === "100px")?.style.translate)).toMatch(/^-72(\.0+)?px/);
      // Broken code: the error is marked at its line, the page keeps the version that compiled.
      await replaceInEditor("useCurrentFrame();", "useCurrentFrame(;");
      await expect.poll(() => readFile(tsx, "utf8"), { timeout: 15000 }).toContain("useCurrentFrame(;");
      await page.waitForSelector(".code-compile", { timeout: 15000 });
      await page.waitForSelector(".code-pane .cm-lint-marker-error");
      expect(await boxWidth()).toBe("321px");
      expect(await sameFrame()).toBe("same-page");
      await replaceInEditor("useCurrentFrame(;", "useCurrentFrame();");
      await expect.poll(() => readFile(tsx, "utf8"), { timeout: 15000 }).toContain("useCurrentFrame();");
      await expect.poll(() => page.locator(".code-compile").count(), { timeout: 15000 }).toBe(0);
      expect(await sameFrame()).toBe("same-page");
      await expect.poll(boxWidth, { timeout: 15000 }).toBe("321px");
    } finally {
      await page.evaluate(() => window.chrisCut.sequence.close());
      await page.waitForFunction(() => !window.chrisCut.sequence.isOpen);
      await writeFile(tsx, original);
    }
  });

  it("without Remotion installed, the clip says why", async () => {
    const dir2 = await freshDir("remotion-missing");
    const file = await makeSample(dir2, { long: false });
    await cp(FIXTURE, path.join(dir2, "anim"), { recursive: true });
    const p = JSON.parse(await readFile(file, "utf8"));
    p.assets.push({ id: "rm", type: "remotion", path: "anim/remotion.chris.json" });
    await writeFile(file, JSON.stringify(p));
    const prev = process.env.CHRISCUT_REMOTION_KIT;
    process.env.CHRISCUT_REMOTION_KIT = path.join(dir2, "nada");
    const s2 = await startServer({ projectFile: file, port: 0, log: false, renderHyperframes: false });
    try {
      const s = (await (await fetch(s2.url + "/api/project")).json()) as ProjectSnapshot;
      expect(s.missing).toContain("rm");
      expect(s.mediaErrors?.rm).toMatch(/Remotion is not installed/);
      expect(await (await fetch(s2.url + "/api/remotion")).json()).toMatchObject({ installed: false, license: null });
    } finally {
      await s2.close();
      process.env.CHRISCUT_REMOTION_KIT = prev;
    }
  });

  it("no errors in the page", () => {
    expect(errors).toEqual([]);
  });
});

describe("Remotion code written as the official skill says (Interactive elements, fps ranges, CSS strings)", () => {
  let dir: string;
  let srv: RunningServer;
  let assetId: string;
  const agent = fakeAgent();
  const tsxFile = () => path.join(dir, "animacoes", "lt", "src", "LowerThird.tsx");
  type Seq = { hash: string; model: SequenceModel; error?: string };

  beforeAll(async () => {
    dir = await freshDir("remotion-skill-style");
    const file = await makeSample(dir, { long: false });
    await cp(path.resolve(import.meta.dirname, "fixtures", "remotion-skill-style"), path.join(dir, "animacoes", "lt"), { recursive: true });
    srv = await startServer({ projectFile: file, port: 0, log: false, agentQuery: agent.query, renderHyperframes: false });
    agent.script.push([{ tools: [{ name: "add_hyperframes", input: { path: "animacoes/lt", start: 0 } }] }, { text: "ok" }]);
    await fetch(srv.url + "/api/chat", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "põe a tarja" }) });
    for (let i = 0; i < 600 && !agent.results[0]?.length; i++) await new Promise((r) => setTimeout(r, 100));
    const s = (await (await fetch(srv.url + "/api/project")).json()) as ProjectSnapshot;
    assetId = s.project.assets.find((a) => a.type === "remotion")!.id;
  }, 120_000);
  afterAll(async () => {
    await srv?.close();
  });

  const get = async () => (await (await fetch(`${srv.url}/api/sequence/${assetId}`)).json()) as Seq;
  const op = async (hash: string, o: unknown) => {
    const r = await fetch(`${srv.url}/api/sequence/${assetId}/op`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ hash, op: o }) });
    const body = (await r.json()) as Seq;
    expect(r.status, body.error).toBe(200);
    return body;
  };
  const el = (m: SequenceModel, label: string) => m.elements.find((e) => e.label === label)!;
  const kfs = (e: SequenceElement, p: string) => e.tweens.find((tw) => tw.props[0] === p)!.keyframes.map((k) => [Math.round(k.time * 30), k.values[p]]);

  it("every <Interactive.Div> is an editable track; x/y from one CSS-string interpolate(), ranges with fps and durationInFrames", async () => {
    const { model } = await get();
    expect(model.composition.codeVars).toEqual({ fps: 30, durationInFrames: 90 });
    const card = el(model, "Name card");
    const role = el(model, "Role");
    expect(card.readOnly).toBeUndefined();
    expect(role.readOnly).toBeUndefined();
    expect(card.codeStyle).toBe(true);
    expect(card.pageNode).toMatch(/^\.chris-seq-\d+-\d+$/);
    expect(card.variable).toBe("name");
    expect(role.text?.trim()).toBe("Reitora");
    expect(kfs(card, "x")).toEqual([[0, -600], [15, 0]]);
    expect(kfs(card, "y")).toEqual([[0, 0], [15, 0]]);
    expect(kfs(card, "opacity")).toEqual([[75, 1], [90, 0]]);
    // Each call belongs to its own element (the Role's scale is not the Name card's).
    expect(card.tweens.map((tw) => tw.props[0]).sort()).toEqual(["opacity", "x", "y"]);
    expect(kfs(role, "scale")).toEqual([[10, 0], [25, 1]]);
    expect([...card.tweens, ...role.tweens].every((tw) => tw.editable)).toBe(true);
  });

  it("the live page tags the <Interactive.Div> for the preview's handles", async () => {
    const { model } = await get();
    const s = (await (await fetch(srv.url + "/api/project")).json()) as ProjectSnapshot;
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ viewport: { width: 540, height: 960 } });
      await page.goto(srv.url + s.media[assetId].hyperframes!.live!);
      await page.waitForFunction(() => (window as unknown as { __playerReady?: boolean }).__playerReady === true);
      const sel = el(model, "Name card").pageNode!;
      await page.waitForSelector(sel, { state: "attached" });
      expect(await page.locator(sel).evaluate((n) => [n.tagName, n.textContent])).toEqual(["DIV", "Ana Souza"]);
    } finally {
      await browser.close();
    }
  });

  it("edits keep the skill's form: the CSS strings, the names in the ranges, the easing; moving the element carries its keyframes", async () => {
    const original = await readFile(tsxFile(), "utf8");
    let { hash, model } = await get();
    ({ hash, model } = await op(hash, { op: "move-keyframe", element: el(model, "Name card").id, from: 0.5, to: 1, props: ["x"] }));
    ({ hash, model } = await op(hash, { op: "props", element: el(model, "Name card").id, time: 0, values: { x: -500 } }));
    ({ hash, model } = await op(hash, { op: "move-keyframe", element: el(model, "Name card").id, from: 2.5, to: 2.4, props: ["opacity"] }));
    ({ hash, model } = await op(hash, { op: "keyframe", element: el(model, "Name card").id, time: 0.5, values: { y: -40 } }));
    let now = await readFile(tsxFile(), "utf8");
    expect(now).toContain(`translate: interpolate(frame, [0, 15, fps], ["-500px 0px", "-250px -40px", "0px 0px"], { easing: Easing.spring({ damping: 200 }), extrapolateLeft: "clamp", extrapolateRight: "clamp" })`);
    expect(now).toContain(`opacity: interpolate(frame, [durationInFrames - 18, durationInFrames], [1, 0]`);
    ({ hash, model } = await op(hash, { op: "timing", element: el(model, "Name card").id, start: 0.2 }));
    now = await readFile(tsxFile(), "utf8");
    expect(now).toContain(`<Interactive.Div from={6}`);
    expect(now).toContain(`[6, 21, fps * 1.2]`);
    expect(now).toContain(`[durationInFrames - 12, durationInFrames + 6]`);
    // The Role: a fixed position next to its scale animation.
    ({ hash, model } = await op(hash, { op: "base", element: el(model, "Role").id, values: { x: 30 } }));
    now = await readFile(tsxFile(), "utf8");
    expect(now).toContain(`scale: interpolate(frame, [10, 25], [0, 1], { extrapolateLeft: "clamp", extrapolateRight: "clamp" }), translate: "30px 0px" }}`);
    // The model follows; nothing else in the file changed.
    expect(kfs(el(model, "Name card"), "x")).toEqual([[6, -500], [21, -250], [36, 0]]);
    const rest = (x: string) => x.split("\n").filter((l) => !/translate|opacity|<Interactive\.Div/.test(l));
    expect(rest(now)).toEqual(rest(original));
  });
});

describe("the chriscut-remotion skill's example", () => {
  let dir: string;
  let srv: RunningServer;
  let assetId: string;
  const agent = fakeAgent();
  const ff = (args: string[]) =>
    new Promise<void>((resolve, reject) => {
      const p = spawn(ffmpegPath(), ["-v", "error", "-y", ...args]);
      p.on("error", reject);
      p.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg ${code}`))));
    });

  beforeAll(async () => {
    dir = await freshDir("remotion-skill-example");
    const file = await makeSample(dir, { long: false });
    const folder = path.join(dir, "animacoes", "lt");
    await cp(path.resolve(import.meta.dirname, "fixtures", "remotion-skill-style"), folder, { recursive: true });
    // The two files exactly as the skill writes them.
    const skill = await readFile(path.resolve(import.meta.dirname, "..", "assets", "agent-skills", "chriscut-remotion", "SKILL.md"), "utf8");
    const part = skill.slice(skill.indexOf("### A complete example"));
    const block = (name: string) => new RegExp("`src/" + name + "`:\\n\\n```tsx\\n([\\s\\S]*?)```").exec(part)![1];
    await writeFile(path.join(folder, "src", "Root.tsx"), block("Root.tsx"));
    await writeFile(path.join(folder, "src", "LowerThird.tsx"), block("LowerThird.tsx"));
    await mkdir(path.join(folder, "public"), { recursive: true });
    await ff(["-f", "lavfi", "-i", "sine=frequency=880:duration=1.2", path.join(folder, "public", "whoosh.mp3")]);
    await ff(["-f", "lavfi", "-i", "color=c=orange:s=120x120", "-frames:v", "1", path.join(folder, "public", "logo.png")]);
    srv = await startServer({ projectFile: file, port: 0, log: false, agentQuery: agent.query, renderHyperframes: false });
    agent.script.push([{ tools: [{ name: "add_hyperframes", input: { path: "animacoes/lt", start: 0 } }] }, { text: "ok" }]);
    await fetch(srv.url + "/api/chat", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "põe a tarja" }) });
    for (let i = 0; i < 600 && !agent.results[0]?.length; i++) await new Promise((r) => setTimeout(r, 100));
    const s = (await (await fetch(srv.url + "/api/project")).json()) as ProjectSnapshot;
    assetId = s.project.assets.find((a) => a.type === "remotion")!.id;
  }, 120_000);
  afterAll(async () => {
    await srv?.close();
  });

  it("is fully editable: one named layer per piece, every interpolate() editable, texts as variables", async () => {
    const { model } = (await (await fetch(`${srv.url}/api/sequence/${assetId}`)).json()) as { model: SequenceModel };
    const seqs = model.elements.filter((e) => e.tag === "Sequence" || ["Bar", "Name", "Role", "Logo", "Whoosh"].includes(e.label ?? ""));
    const names = ["Bar", "Name", "Role", "Logo", "Whoosh"];
    for (const n of names) expect(seqs.find((e) => e.label === n), n).toBeDefined();
    const pieces = names.map((n) => seqs.find((e) => e.label === n)!);
    // Each its own layer, in the order written (the later on top).
    expect(pieces.map((e) => e.track)).toEqual([...pieces.map((e) => e.track)].sort((a, b) => a - b));
    expect(new Set(pieces.map((e) => e.track)).size).toBe(5);
    expect(pieces.every((e) => !e.readOnly)).toBe(true);
    const tweens = pieces.flatMap((e) => e.tweens);
    // translate is read as x and y: Bar 2, Name 3, Role 1, Logo 3.
    expect(tweens.length).toBe(9);
    expect(tweens.every((tw) => tw.editable)).toBe(true);
    expect(model.elements.some((e) => e.variable === "name")).toBe(true);
    expect(model.elements.some((e) => e.variable === "role")).toBe(true);
    expect(model.elements.find((e) => e.kind === "audio")?.volume).toBe(0.8);
  });
});
