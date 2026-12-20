/**
 * Libraries that come with the app for HyperFrames animations (three.js,
 * Matter.js, cannon-es, D3, and the toy3d kit): the catalog and the copy into an animation's
 * folder, the way an assistant reaches them (the editor's MCP tools and the
 * chriscut-hyperframes skill) and that an animation built with them really
 * works in the preview (live page) and in the final render, frame by frame.
 * Real renders, Playwright's headless Chrome; the assistant is the fake agent.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { makeSample } from "../examples/make-sample.js";
import { ffmpegPath } from "../src/core/ffmpeg.js";
import { animationLibs, installAnimationLibs, libScript } from "../src/server/animation-libs.js";
import { describeCall } from "../src/server/chat.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import type { ProjectSnapshot } from "../src/server/types.js";
import { t } from "../src/i18n/index.js";
import { fakeAgent } from "./fake-agent.js";
import { freshDir } from "./helpers.js";

const GLOBALS: Record<string, string> = { three: "THREE", matter: "Matter", cannon: "CANNON", d3: "d3", toy3d: "TOY" };

describe("animation libraries: the catalog and the copy into an animation", () => {
  let dir: string;
  let browser: Browser;
  beforeAll(async () => {
    dir = await freshDir("animation-libs-unit");
    await mkdir(path.join(dir, "animacoes", "x"), { recursive: true });
    browser = await chromium.launch();
  });
  afterAll(() => browser?.close());

  it("lists the five libraries with their global, file and version (the installed package's, or toy3d's own)", () => {
    const libs = animationLibs();
    expect(libs.map((l) => l.id)).toEqual(["three", "matter", "cannon", "d3", "toy3d"]);
    expect(libs.find((l) => l.id === "toy3d")!.needs).toEqual(["three"]);
    for (const l of libs) {
      expect(l.global).toBe(GLOBALS[l.id]);
      expect(l.file).toMatch(/\.min\.js$/);
      expect(l.version).toMatch(/^\d+\.\d+\.\d+/);
      expect(l.about.length).toBeGreaterThan(30);
    }
  });

  it("the shipped scripts are what package.json pins (npm run libs:build)", async () => {
    const root = path.resolve(import.meta.dirname, "..");
    const script = path.join(root, "scripts", "animation-libs.mjs");
    const { buildLibs, LIBS } = (await import(script)) as { buildLibs(): Promise<Map<string, Buffer>>; LIBS: { id: string; pkg: string | null; src?: string; file: string }[] };
    const pkg = JSON.parse(await readFile(path.join(root, "package.json"), "utf8")) as { dependencies: Record<string, string>; devDependencies: Record<string, string> };
    const built = await buildLibs();
    for (const [file, body] of built) expect((await readFile(path.join(root, "assets", "animation-libs", file))).equals(body), file).toBe(true);
    for (const l of LIBS) {
      if (!l.pkg) {
        // Our own library: built from assets/animation-libs-src, versioned by its header.
        const head = await readFile(path.join(root, "assets", "animation-libs-src", l.src!), "utf8");
        expect(head.startsWith(`/*!\n * ${l.src} ${animationLibs().find((x) => x.id === l.id)!.version} `), l.id).toBe(true);
        continue;
      }
      // Exact pins, and none of them in the installer (dependencies).
      expect(pkg.devDependencies[l.pkg], l.pkg).toMatch(/^\d+\.\d+\.\d+$/);
      expect(pkg.dependencies[l.pkg], l.pkg).toBeUndefined();
      expect(animationLibs().find((x) => x.id === l.id)!.version).toBe(pkg.devDependencies[l.pkg]);
    }
  });

  it("copies them into <animation>/lib/, once (same content: not written again) and keeps the notices", async () => {
    const first = await installAnimationLibs(dir, "animacoes/x", ["three", "matter", "cannon", "d3", "three"]);
    expect(first.folder).toBe("animacoes/x");
    expect(first.libs.map((l) => [l.id, l.src, l.written])).toEqual([
      ["three", "lib/three.min.js", true],
      ["matter", "lib/matter.min.js", true],
      ["cannon", "lib/cannon-es.min.js", true],
      ["d3", "lib/d3.min.js", true],
    ]);
    for (const l of first.libs) expect(existsSync(path.join(dir, "animacoes", "x", l.src))).toBe(true);
    const again = await installAnimationLibs(dir, path.join(dir, "animacoes", "x"), ["d3"]);
    expect(again.libs[0].written).toBe(false);
    // Licence notices of the libraries stay in their files.
    expect((await readFile(path.join(dir, "animacoes", "x", "lib", "three.min.js"), "utf8")).includes("SPDX-License-Identifier: MIT")).toBe(true);
    expect((await readFile(path.join(dir, "animacoes", "x", "lib", "d3.min.js"), "utf8")).startsWith("// https://d3js.org")).toBe(true);
  });

  it("toy3d brings three.js with it, loaded first", async () => {
    await mkdir(path.join(dir, "animacoes", "toy"), { recursive: true });
    const r = await installAnimationLibs(dir, "animacoes/toy", ["toy3d"]);
    expect(r.libs.map((l) => [l.id, l.src])).toEqual([
      ["three", "lib/three.min.js"],
      ["toy3d", "lib/toy3d.min.js"],
    ]);
    expect((await readFile(path.join(dir, "animacoes", "toy", "lib", "toy3d.min.js"), "utf8")).includes("MIT License")).toBe(true);
  });

  it("refuses what is not an existing folder inside the project, an unknown library and an empty list", async () => {
    await expect(installAnimationLibs(dir, "..", ["d3"])).rejects.toThrow(/inside the project folder/);
    await expect(installAnimationLibs(dir, path.resolve(dir, "..", "outside"), ["d3"])).rejects.toThrow(/inside the project folder/);
    await expect(installAnimationLibs(dir, ".", ["d3"])).rejects.toThrow(/inside the project folder/);
    await expect(installAnimationLibs(dir, "animacoes/nao-existe", ["d3"])).rejects.toThrow(/does not exist/);
    await expect(installAnimationLibs(dir, "animacoes/x", ["pixi"])).rejects.toThrow(/Unknown library "pixi"/);
    await expect(installAnimationLibs(dir, "animacoes/x", [])).rejects.toThrow(/at least one/);
  });

  it("each file is a plain browser script that defines its global (no module, no network)", async () => {
    const page = await browser.newPage();
    const errs: string[] = [];
    page.on("pageerror", (e) => errs.push(e.message));
    await page.setContent("<!doctype html><html><body></body></html>");
    for (const l of animationLibs()) await page.addScriptTag({ content: (await libScript(l.id)).toString("utf8") });
    const probe = await page.evaluate(() => {
      const w = window as unknown as Record<string, any>;
      return {
        scene: typeof w.THREE.Scene,
        addons: ["GLTFLoader", "RoundedBoxGeometry", "EffectComposer", "RenderPass", "UnrealBloomPass", "ShaderPass", "OutputPass", "RoomEnvironment", "GTAOPass", "BokehPass", "SMAAPass", "FXAAPass", "SimplexNoise"].map((n) => typeof w.THREE[n]),
        utils: [typeof w.THREE.BufferGeometryUtils.mergeGeometries, typeof w.THREE.SkeletonUtils.clone],
        matter: typeof w.Matter.Engine.update,
        cannon: typeof w.CANNON.World,
        d3: typeof w.d3.scaleLinear,
        toy: [typeof w.TOY.film, typeof w.TOY.character, typeof w.TOY.sets.pharmacy, typeof w.TOY.shot],
      };
    });
    expect(errs).toEqual([]);
    expect(probe).toEqual({
      scene: "function",
      addons: Array(13).fill("function"),
      utils: ["function", "function"],
      matter: "function",
      cannon: "function",
      d3: "function",
      toy: Array(4).fill("function"),
    });
    await page.close();
  });

  it("TOY.film builds a scene from a beat sheet and draws it by time (sets, cast, props, labels, camera)", async () => {
    const page = await browser.newPage({ viewport: { width: 270, height: 480 } });
    const errs: string[] = [];
    page.on("pageerror", (e) => errs.push(e.message));
    await page.setContent('<!doctype html><html><body style="margin:0"><div id="root" data-composition-id="main" data-width="270" data-height="480" data-duration="4"><canvas id="gl"></canvas></div></body></html>');
    for (const id of ["three", "toy3d"] as const) await page.addScriptTag({ content: (await libScript(id)).toString("utf8") });
    const spec = {
      quality: "draft",
      cast: { a: { shirt: 0xf2c933 }, b: { coat: true, hair: "bald" }, h: { shirt: 0xe23b3b } },
      sets: { shop: { type: "pharmacy" }, crowd: { type: "crowd", count: 19 } },
      props: { box: { type: "medBox", label: "X" } },
      words: [[0.1, "um"], [0.5, "dois"]],
      beats: [
        { id: "b1", start: 0, end: 1, set: "shop", cast: { a: { at: "counterLeft", action: "talk", talk: true }, b: { at: "counterRight" } }, props: { box: { at: "counterTop" } }, camera: { size: "wide", on: "counter" } },
        { id: "b2", start: 1, end: 2, set: "shop", cast: { a: { at: "counterLeft", action: "tug" }, b: { at: "counterRight", action: "tug" } }, props: { box: { held: ["a", "b"] } }, labels: [{ text: "OI", at: "a" }], camera: { size: "close", on: "b" } },
        { id: "b3", start: 2, end: 3, set: "shop", cast: { a: { at: "counterLeft", action: "fall" }, b: { at: "counterRight", action: "shock" } }, props: { box: { fly: { from: ["a", "b"] } } }, camera: { size: "wide", on: "counter", angle: "high" } },
        { id: "b4", start: 3, end: 4, set: "crowd", cast: { h: { at: "hero", action: "cheer" } }, camera: { size: "wide", on: "hero", move: "pullOut" } },
      ],
    };
    const r = await page.evaluate(async (spec) => {
      const w = window as unknown as Record<string, any>;
      const film = await w.TOY.film(spec);
      const pixels = (t: number) => {
        film.renderAt(t);
        const gl = film.stage.renderer.getContext();
        const px = new Uint8Array(270 * 480 * 4);
        gl.readPixels(0, 0, 270, 480, gl.RGBA, gl.UNSIGNED_BYTE, px);
        let h = 0;
        for (let i = 0; i < px.length; i += 97) h = (h * 31 + px[i]) >>> 0;
        return h;
      };
      const frames = [0.5, 1.5, 2.6, 3.5].map(pixels);
      const again = pixels(1.5);
      return { quality: film.quality, frames, again, ready: w.__hf.buildReady.toy3d instanceof Promise };
    }, spec);
    expect(errs).toEqual([]);
    expect(r.quality).toBe("draft");
    expect(r.ready).toBe(true);
    expect(new Set(r.frames).size).toBe(4);
    expect(r.again).toBe(r.frames[1]); // the same time draws the same frame
    // An unknown name stops with the beat's id.
    const bad = await page.evaluate(async (spec) => {
      const w = window as unknown as Record<string, any>;
      return w.TOY.film({ ...spec, beats: [{ ...spec.beats[0], set: "moon" }] }).then(() => "", (e: Error) => e.message);
    }, spec);
    expect(bad).toMatch(/beat "b1".*"moon"/);
    await page.close();
  }, 60_000);

  it("every set the 3D skill names exists with the anchors it names, by day and by night; a seat anchor sits", async () => {
    // The sets tables of references/beats.md: "| `type` | options | `anchor` …, `other` (*seat*) |".
    const md = await readFile(path.join(process.cwd(), "assets", "agent-skills", "chriscut-3d", "references", "beats.md"), "utf8");
    const documented = md.split("\n").filter((l) => /^\| `[a-zA-Z]+` \|/.test(l) && l.split("|").length === 5).map((l) => {
      const [, type, , anchors] = l.split("|");
      return { type: type.trim().replace(/`/g, ""), anchors: [...anchors.matchAll(/`([a-zA-Z0-9]+)`/g)].map((m) => m[1]) };
    }).filter((s) => !["medBox", "sign"].includes(s.type));
    expect(documented.length).toBeGreaterThanOrEqual(24);
    const page = await browser.newPage({ viewport: { width: 180, height: 320 } });
    const errs: string[] = [];
    page.on("pageerror", (e) => errs.push(e.message));
    await page.setContent('<!doctype html><html><body style="margin:0"><div id="root" data-composition-id="main" data-width="180" data-height="320" data-duration="1"><canvas id="gl"></canvas></div></body></html>');
    for (const id of ["three", "toy3d"] as const) await page.addScriptTag({ content: (await libScript(id)).toString("utf8") });
    const r = await page.evaluate(async (documented) => {
      const T = (window as unknown as Record<string, any>).TOY;
      const missing: string[] = [];
      for (const { type, anchors } of documented) {
        if (typeof T.sets[type] !== "function") { missing.push(type); continue; }
        for (const time of ["day", "night"]) {
          const s = T.sets[type]({ time });
          for (const a of anchors) if (!s.anchors[a]) missing.push(`${type}.${a}`);
        }
      }
      // One film through every set: each beat draws something of its own, at night too.
      const types = documented.map((d) => d.type);
      const sets: Record<string, unknown> = {};
      types.forEach((t) => { sets[t] = { type: t }; sets[t + "N"] = { type: t, time: "night" }; });
      const beats = types.flatMap((t, i) => [
        { id: t, start: i * 2, end: i * 2 + 1, set: t, cast: { a: { at: Object.keys(T.sets[t]({}).anchors)[0] } }, camera: { size: "wide" } },
        { id: t + "N", start: i * 2 + 1, end: i * 2 + 2, set: t + "N", camera: { size: "wide" } },
      ]);
      const film = await T.film({ quality: "draft", width: 180, height: 320, duration: types.length * 2, cast: { a: {} }, sets, beats });
      const hash = (t: number) => {
        film.renderAt(t);
        const gl = film.stage.renderer.getContext(), px = new Uint8Array(180 * 320 * 4);
        gl.readPixels(0, 0, 180, 320, gl.RGBA, gl.UNSIGNED_BYTE, px);
        let h = 0; for (let i = 0; i < px.length; i += 61) h = (h * 31 + px[i]) >>> 0;
        return h;
      };
      const frames = beats.map((b) => hash(b.start + 0.5));
      // Seated: on a seat anchor the default action is "sit" (the hips come down).
      const seat = T.sets.cafe({}).anchors.seatLeft;
      const sit = T.actions.sit(0.3, {});
      return { missing, distinct: new Set(frames).size, beats: beats.length, seat: !!seat.sit, sitDrop: sit.bodyPos[1] };
    }, documented);
    expect(errs).toEqual([]);
    expect(r.missing).toEqual([]);
    expect(r.distinct).toBe(r.beats);
    expect(r.seat).toBe(true);
    expect(r.sitDrop).toBeLessThan(-0.2);
    await page.close();
  }, 120_000);

  it("the style guide's recipes run as written: new sets and people in the kit's style, and the style check catches what is not", async () => {
    const md = await readFile(path.join(process.cwd(), "assets", "agent-skills", "chriscut-3d", "references", "style.md"), "utf8");
    const blocks = [...md.matchAll(/```js\n([\s\S]*?)```/g)].map((m) => m[1]);
    expect(blocks.length).toBeGreaterThanOrEqual(3);
    // Every block the guide names exists (TOY.build.<name>, TOY.palette.<name>, TOY.size.<name>).
    const page = await browser.newPage({ viewport: { width: 180, height: 320 } });
    const errs: string[] = [], warns: string[] = [];
    page.on("pageerror", (e) => errs.push(e.message));
    page.on("console", (m) => { if (m.text().startsWith("toy3d style:")) warns.push(m.text()); });
    await page.setContent('<!doctype html><html><body style="margin:0"><div id="root" data-composition-id="main" data-width="180" data-height="320" data-duration="3"><canvas id="gl"></canvas></div></body></html>');
    for (const id of ["three", "toy3d"] as const) await page.addScriptTag({ content: (await libScript(id)).toString("utf8") });
    const before = await page.evaluate(() => { const T = (window as unknown as Record<string, any>).TOY; return { sets: Object.keys(T.sets), people: Object.keys(T.characters) }; });
    for (const b of blocks) await page.addScriptTag({ content: b });
    const named = {
      build: [...md.matchAll(/`(box|cylinder|sphere|put|picture|text|glass|speckle|ground|room|street|sky|nightLight|moving|updates|set|posters|screen|board)[(.`]/g)].map((m) => m[1]),
      palette: [...md.split("## Palette")[1].split("## Building")[0].matchAll(/`([a-zA-Z0-9]+)`/g)].map((m) => m[1]).filter((n) => !/^skin\d$/.test(n) || n === "skin1"),
    };
    const r = await page.evaluate(async ({ before, named }) => {
      const T = (window as unknown as Record<string, any>).TOY;
      const newSets = Object.keys(T.sets).filter((n) => !before.sets.includes(n));
      const newPeople = Object.keys(T.characters).filter((n) => !before.people.includes(n));
      const missing = [...named.build.filter((n) => !(n in T.build)), ...named.palette.filter((n) => typeof T.palette[n] !== "number")];
      const lints = [...newSets.flatMap((n) => ["day", "night"].flatMap((time) => T.lint(T.sets[n]({ time }), n))), ...newPeople.flatMap((n) => T.lint(T.characters[n]({}).root, n))];
      const film = await T.film({ quality: "draft", width: 180, height: 320, duration: newSets.length,
        cast: Object.fromEntries(newPeople.map((p) => [p, { type: p }])), sets: Object.fromEntries(newSets.map((s) => [s, { type: s }])),
        beats: newSets.map((s, i) => ({ id: s, start: i, end: i + 1, set: s, cast: Object.fromEntries(newPeople.map((p, k) => [p, { at: "center", x: k * 0.6 }])), camera: { size: "wide" } })) });
      film.renderAt(0.5);
      // What the check reports: a shiny material, a photo texture, a set without anchors.
      const THREE = (window as unknown as Record<string, any>).THREE;
      const bad = new THREE.Group();
      bad.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshPhongMaterial()));
      bad.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ metalness: 1, roughness: 0.05 })));
      const img = new Image(2, 2); bad.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ map: new THREE.Texture(img) })));
      return { newSets, newPeople, missing, lints, style: film.style, caught: T.lint({ group: bad, bg: 0 }, "bad") };
    }, { before, named });
    expect(errs).toEqual([]);
    expect(r.newSets.length).toBeGreaterThanOrEqual(2);
    expect(r.newPeople.length).toBeGreaterThanOrEqual(1);
    expect(r.missing).toEqual([]);
    expect(r.lints).toEqual([]);
    expect(r.style).toEqual([]);
    expect(warns).toEqual([]);
    const caught = r.caught.join("\n");
    for (const s of ["no anchors", "MeshPhongMaterial", "metallic", "picture file"]) expect(caught).toContain(s);
    await page.close();
  }, 120_000);
});

/**
 * Bounding box of the opaque pixels near a color inside a region of the
 * animation's transparent WebM at `ss` seconds (null when none).
 */
function colorBox(file: string, ss: number, region: { x: number; y: number; w: number; h: number }, rgb: number[], tol = 60): Promise<{ left: number; top: number; right: number; bottom: number } | null> {
  return new Promise((resolve, reject) => {
    const p = spawn(ffmpegPath(), ["-v", "error", "-c:v", "libvpx-vp9", "-ss", String(ss), "-i", file, "-frames:v", "1", "-vf", `crop=${region.w}:${region.h}:${region.x}:${region.y},format=rgba`, "-f", "rawvideo", "-"]);
    const chunks: Buffer[] = [];
    p.stdout.on("data", (d: Buffer) => chunks.push(d));
    p.on("close", (code) => {
      if (code !== 0) return reject(new Error(`ffmpeg ${code}`));
      const b = Buffer.concat(chunks);
      const box = { left: Infinity, top: Infinity, right: -1, bottom: -1 };
      for (let y = 0; y < region.h; y++)
        for (let x = 0; x < region.w; x++) {
          const i = (y * region.w + x) * 4;
          if (b[i + 3] > 200 && Math.abs(b[i] - rgb[0]) <= tol && Math.abs(b[i + 1] - rgb[1]) <= tol && Math.abs(b[i + 2] - rgb[2]) <= tol) {
            box.left = Math.min(box.left, x);
            box.right = Math.max(box.right, x);
            box.top = Math.min(box.top, y);
            box.bottom = Math.max(box.bottom, y);
          }
        }
      resolve(box.right < 0 ? null : { left: box.left + region.x, top: box.top + region.y, right: box.right + region.x, bottom: box.bottom + region.y });
    });
  });
}

/**
 * An animation the way the assistant writes it from chriscut-hyperframes ›
 * references/libs.md: every piece drawn from the hf-seek time, physics
 * simulated once at load. 1080×1920, four quadrants:
 *   top left   three.js   a green square, x = 40 + 200·t
 *   top right  Matter.js  a red ball falling and bouncing on a floor
 *   bottom left cannon-es a yellow ball falling and bouncing
 *   bottom right D3       a blue bar that grows with t
 */
const COMPOSITION = `<!doctype html><html><head><meta charset="UTF-8"/>
<script src="lib/three.min.js"></script>
<script src="lib/matter.min.js"></script>
<script src="lib/cannon-es.min.js"></script>
<script src="lib/d3.min.js"></script>
<style>
html,body{margin:0;width:1080px;height:1920px;overflow:hidden;background:transparent}
#root{position:relative;width:1080px;height:1920px}
#gl{position:absolute;left:0;top:0}#phys{position:absolute;left:540px;top:0}#cn{position:absolute;left:0;top:400px}#chart{position:absolute;left:540px;top:400px}
</style></head><body>
<div id="root" data-composition-id="libs" data-start="0" data-duration="3" data-width="1080" data-height="1920">
<canvas id="gl" width="540" height="400"></canvas><canvas id="phys" width="540" height="400"></canvas><canvas id="cn" width="540" height="400"></canvas><svg id="chart" width="540" height="400"></svg>
<script>
const FPS = 60, DURATION = 3;
// three.js
const renderer = new THREE.WebGLRenderer({ canvas: document.getElementById("gl"), alpha: true, antialias: false, preserveDrawingBuffer: true });
renderer.setSize(540, 400, false); renderer.setClearColor(0x000000, 0);
const scene = new THREE.Scene();
const camera = new THREE.OrthographicCamera(0, 540, 400, 0, -10, 10);
const sq = new THREE.Mesh(new THREE.PlaneGeometry(60, 60), new THREE.MeshBasicMaterial({ color: 0x00ff00 }));
scene.add(sq);
// Matter.js, simulated once
const engine = Matter.Engine.create({ gravity: { x: 0, y: 1 } });
const ball = Matter.Bodies.circle(270, 40, 30, { restitution: 0.6 });
Matter.Composite.add(engine.world, [ball, Matter.Bodies.rectangle(270, 410, 800, 40, { isStatic: true })]);
const mt = [];
for (let k = 0; k <= DURATION * FPS; k++) { mt.push({ x: ball.position.x, y: ball.position.y }); Matter.Engine.update(engine, 1000 / FPS); }
// cannon-es, simulated once
const world = new CANNON.World({ gravity: new CANNON.Vec3(0, -200, 0) });
const sph = new CANNON.Body({ mass: 1, shape: new CANNON.Sphere(30), position: new CANNON.Vec3(270, 340, 0) });
sph.material = new CANNON.Material({ restitution: 0.6 });
const gnd = new CANNON.Body({ type: CANNON.Body.STATIC, shape: new CANNON.Plane(), material: sph.material });
gnd.quaternion.setFromEuler(-Math.PI / 2, 0, 0);
gnd.position.set(0, 0, 0);
world.addBody(sph); world.addBody(gnd);
const cs = [];
for (let k = 0; k <= DURATION * FPS; k++) { cs.push(sph.position.y); world.step(1 / FPS); }
// D3
const sx = d3.scaleLinear().domain([0, 3]).range([0, 480]);
const bar = d3.select("#chart").append("rect").attr("x", 20).attr("y", 170).attr("height", 60).attr("fill", "#0000ff");
function renderAt(t) {
  sq.position.set(40 + 200 * t, 200, 0);
  renderer.render(scene, camera);
  const f = Math.min(DURATION * FPS, Math.round(t * FPS));
  const c = document.getElementById("phys").getContext("2d"); c.clearRect(0, 0, 540, 400); c.fillStyle = "#ff0000"; c.beginPath(); c.arc(mt[f].x, mt[f].y, 30, 0, 7); c.fill();
  const d = document.getElementById("cn").getContext("2d"); d.clearRect(0, 0, 540, 400); d.fillStyle = "#ffff00"; d.beginPath(); d.arc(270, 400 - cs[f], 30, 0, 7); d.fill();
  bar.attr("width", sx(t));
}
window.addEventListener("hf-seek", (e) => renderAt(e.detail.time));
renderAt(0);
</script></div></body></html>`;

describe("an assistant builds an animation with the libraries (fake agent, real preview and render)", () => {
  let dir: string;
  let srv: RunningServer;
  let browser: Browser;
  let page: Page;
  const agent = fakeAgent();
  const snap = async () => (await (await fetch(srv.url + "/api/project")).json()) as ProjectSnapshot;
  const chat = (text: string) => fetch(srv.url + "/api/chat", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text }) });
  let assetId = "";

  beforeAll(async () => {
    dir = await freshDir("animation-libs");
    const file = await makeSample(dir, { long: false });
    // What the assistant does with Bash/Write before calling the editor's tools: the folder and the HTML.
    await mkdir(path.join(dir, "animacoes", "libs"), { recursive: true });
    await writeFile(path.join(dir, "animacoes", "libs", "index.html"), COMPOSITION);
    srv = await startServer({ projectFile: file, port: 0, log: false, agentQuery: agent.query });
    browser = await chromium.launch({ args: ["--enable-blink-features=CanvasDrawElement"] });
    page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
  });
  afterAll(async () => {
    await browser?.close();
    await srv?.close();
  });

  it("the assistant finds the libraries, reads how to use them, installs them and puts the animation on the timeline", async () => {
    agent.script.push([
      {
        tools: [
          { name: "list_skills", input: {} },
          { name: "read_skill", input: { name: "chriscut-hyperframes" } },
          { name: "read_skill", input: { name: "chriscut-hyperframes", file: "references/libs.md" } },
          { name: "list_animation_libs", input: {} },
          { name: "add_animation_libs", input: { folder: "animacoes/libs", libs: ["three", "matter", "cannon", "d3"] } },
          { name: "add_animation_libs", input: { folder: "../fora", libs: ["d3"] } },
          { name: "add_animation_libs", input: { folder: "animacoes/libs", libs: ["pixi"] } },
          { name: "add_hyperframes", input: { path: "animacoes/libs", start: 0.5, name: "Libs" } },
        ],
      },
      { text: "Pronto." },
    ]);
    expect((await chat("faça uma animação 3D com física")).ok).toBe(true);
    await expect.poll(() => agent.results[0]?.length ?? 0, { timeout: 30000 }).toBe(8);
    const [list, skill, libsMd, libs, add, outside, unknown] = agent.results[0].map((r) => r.result as { isError?: boolean; content: { text: string }[] });
    const txt = (r: { content: { text: string }[] }) => r.content[0].text;

    // The skill list shows chriscut-hyperframes; its SKILL.md tells to use the two tools and points at references/libs.md.
    expect((JSON.parse(txt(list)) as { skills: { name: string }[] }).skills.map((s) => s.name)).toContain("chriscut-hyperframes");
    for (const s of ["list_animation_libs", "add_animation_libs", "references/libs.md", "three.js", "Matter.js", "cannon-es", "D3", "hf-seek", "lib/"]) expect(txt(skill), s).toContain(s);
    // The reference has the recipe of each library and the rule that keeps the render exact.
    for (const s of ["THREE.WebGLRenderer", "Matter.Engine.update", "world.step(1 / FPS)", "never `world.fixedStep()`", "d3.scaleBand", "hf-seek", "e.detail.time", "buildReady", "mulberry32", "never `Matter.Runner`", "window.__hf"]) expect(txt(libsMd), s).toContain(s);

    // The catalog.
    const catalog = JSON.parse(txt(libs)) as { libs: { id: string; global: string; version: string; file: string }[]; install: string };
    expect(catalog.libs.map((l) => [l.id, l.global])).toEqual([["three", "THREE"], ["matter", "Matter"], ["cannon", "CANNON"], ["d3", "d3"], ["toy3d", "TOY"]]);
    expect(catalog.install).toBe("add_animation_libs");

    // The install: files in the folder and the tags to paste.
    expect(add.isError).toBeUndefined();
    const installed = JSON.parse(txt(add)) as { folder: string; scripts: string[]; libs: { src: string }[]; note: string };
    expect(installed.folder).toBe("animacoes/libs");
    expect(installed.scripts).toEqual(['<script src="lib/three.min.js"></script>', '<script src="lib/matter.min.js"></script>', '<script src="lib/cannon-es.min.js"></script>', '<script src="lib/d3.min.js"></script>']);
    for (const l of installed.libs) expect(existsSync(path.join(dir, "animacoes", "libs", l.src))).toBe(true);
    expect(installed.note).toContain("GSAP timeline");

    // Mistakes come back as readable errors and write nothing.
    expect(outside.isError).toBe(true);
    expect(txt(outside)).toMatch(/inside the project folder/);
    expect(existsSync(path.join(dir, "..", "fora"))).toBe(false);
    expect(unknown.isError).toBe(true);
    expect(txt(unknown)).toMatch(/Unknown library "pixi".*three, matter, cannon, d3/);

    // The tool lines the user sees, in the app's language.
    expect(describeCall("mcp__editor__list_animation_libs", {})).toBe(t("chatSrv.toolLibs"));
    expect(describeCall("mcp__editor__add_animation_libs", { libs: ["three", "d3"] })).toBe(t("chatSrv.toolAddLibs", { libs: "three, d3" }));

    // The animation is on the timeline.
    const s = await snap();
    assetId = s.project.assets.find((a) => a.type === "hyperframes")!.id;
    expect(s.project.clips.find((c) => c.asset === assetId)).toMatchObject({ start: 0.5, name: "Libs" });
    expect(s.media[assetId]).toMatchObject({ kind: "video", duration: 3, width: 1080, height: 1920 });
  });

  it("the system prompt points the assistant at the skill that tells about them", async () => {
    const sys = (agent.calls[0].options.systemPrompt as { append: string }).append;
    // One line in the prompt; the tool and the recipes are the skill's.
    expect(sys).toContain("- Libraries, sound, narration and per-clip texts: `chriscut-hyperframes` (read it before writing an animation).");
    const folder = path.resolve(import.meta.dirname, "..", "assets", "agent-skills", "chriscut-hyperframes");
    const skill = await readFile(path.join(folder, "SKILL.md"), "utf8");
    expect(skill).toContain("add_animation_libs");
    expect(skill).toContain("references/libs.md");
    expect(existsSync(path.join(folder, "references", "libs.md"))).toBe(true);
  });

  it("the preview (live page) draws each library's content from the seek time", async () => {
    const live = await browser.newPage({ viewport: { width: 1080, height: 1920 } });
    const errs: string[] = [];
    live.on("pageerror", (e) => errs.push(e.message));
    live.on("requestfailed", (r) => errs.push(`failed: ${r.url()}`));
    await live.goto(`${srv.url}/hf/${assetId}/index.html`);
    await live.waitForFunction(() => !!(window as unknown as { __player?: { seek?: unknown } }).__player?.seek);
    const sample = async (time: number) => {
      await live.evaluate((tt) => (window as unknown as { __player: { seek(t: number): void } }).__player.seek(tt), time);
      await live.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
      return live.evaluate(() => {
        // The three.js canvas is copied into a 2D one so its pixels can be read.
        const read = (id: string) => {
          const src = document.getElementById(id) as HTMLCanvasElement;
          const c = document.createElement("canvas");
          c.width = src.width;
          c.height = src.height;
          const x = c.getContext("2d")!;
          x.drawImage(src, 0, 0);
          const d = x.getImageData(0, 0, c.width, c.height).data;
          let l = Infinity, top = Infinity, n = 0;
          for (let i = 0; i < d.length; i += 4)
            if (d[i + 3] > 200) {
              const px = (i / 4) % c.width, py = Math.floor(i / 4 / c.width);
              l = Math.min(l, px);
              top = Math.min(top, py);
              n++;
            }
          return { left: l, top, n };
        };
        const bar = document.querySelector("#chart rect")!.getAttribute("width");
        return { gl: read("gl"), phys: read("phys"), cn: read("cn"), bar: Number(bar) };
      });
    };
    const a = await sample(0.5);
    const b = await sample(2);
    const a2 = await sample(0.5); // out of order, back again: the same frame
    expect(errs).toEqual([]);
    // three.js: the square moved 300 px to the right.
    expect(a.gl.n).toBeGreaterThan(3000);
    expect(b.gl.left - a.gl.left).toBeGreaterThanOrEqual(295);
    expect(b.gl.left - a.gl.left).toBeLessThanOrEqual(305);
    // Matter.js and cannon-es: the balls are somewhere else at 2 s than at 0.5 s.
    expect(a.phys.top).not.toBe(b.phys.top);
    expect(a.cn.top).not.toBe(b.cn.top);
    expect(b.cn.top).toBeGreaterThan(a.cn.top + 100);
    // D3: the bar grew with time (160 px at 1 s → 320 at 2 s: width = 160·t).
    expect(a.bar).toBeCloseTo(80, 0);
    expect(b.bar).toBeCloseTo(320, 0);
    // Seeking backwards gives the same frame: nothing depends on the previous one.
    expect(a2).toEqual(a);
    await live.close();
  });

  it("the render (the animation's transparent video) shows them: positions follow the time, in the right place of the frame", async () => {
    await expect.poll(async () => (await snap()).media[assetId].hyperframes?.status, { timeout: 180000, interval: 500 }).toBe("ready");
    const s = await snap();
    const res = await fetch(srv.url + s.media[assetId].url);
    expect(res.ok).toBe(true);
    const file = path.join(dir, "out", "libs.webm");
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, Buffer.from(await res.arrayBuffer()));
    const q = (x: number, y: number) => ({ x, y, w: 540, h: 400 });
    const GREEN = [0, 255, 0], BLUE = [0, 0, 255], RED = [255, 0, 0], YELLOW = [255, 255, 0];
    // Animation time 0.5 s and 2 s.
    const g1 = await colorBox(file, 0.5, q(0, 0), GREEN);
    const g2 = await colorBox(file, 2, q(0, 0), GREEN);
    expect(g1, "three.js square at 0.5 s").not.toBeNull();
    expect(g2, "three.js square at 2 s").not.toBeNull();
    // Left edge 40 + 200·t − 30: 110 at 0.5 s, 410 at 2 s; 60 px square.
    expect(Math.abs(g1!.left - 110)).toBeLessThanOrEqual(4);
    expect(Math.abs(g2!.left - 410)).toBeLessThanOrEqual(4);
    expect(Math.abs(g1!.bottom - g1!.top + 1 - 60)).toBeLessThanOrEqual(4);
    // D3 bar: 160·t wide.
    const b1 = await colorBox(file, 0.5, q(540, 400), BLUE);
    const b2 = await colorBox(file, 2, q(540, 400), BLUE);
    expect(Math.abs(b1!.right - b1!.left + 1 - 80)).toBeLessThanOrEqual(4);
    expect(Math.abs(b2!.right - b2!.left + 1 - 320)).toBeLessThanOrEqual(4);
    // Matter.js (falls from y = 40) and cannon-es (falls from y = 60 in screen terms): lower later.
    const r1 = await colorBox(file, 0.5, q(540, 0), RED);
    const r2 = await colorBox(file, 2, q(540, 0), RED);
    const y1 = await colorBox(file, 0.5, q(0, 400), YELLOW);
    const y2 = await colorBox(file, 2, q(0, 400), YELLOW);
    for (const [name, v] of [["Matter.js 0.5", r1], ["Matter.js 2", r2], ["cannon-es 0.5", y1], ["cannon-es 2", y2]] as const) expect(v, name).not.toBeNull();
    expect(r2!.top).toBeGreaterThan(r1!.top + 100);
    expect(y2!.top).toBeGreaterThan(y1!.top + 100);
    // Everything else stays transparent: the overlay does not paint the frame.
    expect(await colorBox(file, 0.5, { x: 0, y: 1000, w: 1080, h: 900 }, [0, 0, 0], 255)).toBeNull();
  });
});
