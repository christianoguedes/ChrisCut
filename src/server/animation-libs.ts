/**
 * Libraries that come with the app for HyperFrames animations (three.js,
 * Matter.js, cannon-es, D3, and ChrisCut's own toy3d kit on top of three.js):
 * plain browser scripts a composition loads with
 * `<script src="lib/<file>">`. The render runs the HyperFrames CLI inside
 * the animation's folder and the preview serves that same folder, so the
 * files are copied into `<animation>/lib/` (no CDN, works offline, the
 * version never drifts; `lib/` is the folder the official HyperFrames skills
 * use for local libraries). The assistants do it with the editor's tool
 * `add_animation_libs`; `chriscut-hyperframes` explains how to use each one.
 *
 * Each library is one self-contained file that sets a global (THREE, Matter,
 * CANNON, d3, TOY), built by `npm run libs:build` (scripts/animation-libs.mjs)
 * into assets/animation-libs/ and committed: the npm ones from exactly pinned
 * devDependencies (out of the installer), toy3d from
 * assets/animation-libs-src/toy3d.js.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** The scripts shipped with the app. */
export const ANIMATION_LIBS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "assets", "animation-libs");

export type AnimationLibId = "three" | "matter" | "cannon" | "d3" | "toy3d";

export interface AnimationLib {
  id: AnimationLibId;
  name: string;
  /** The global the script defines. */
  global: string;
  /** File name inside the animation's `lib/` folder. */
  file: string;
  version: string;
  /** What it is for (English: it reaches the assistants as a tool result). */
  about: string;
  /** Libraries it runs on: copied with it, and loaded before it. */
  needs?: AnimationLibId[];
}

/** The folder, inside an animation, the libraries are copied to. */
export const LIB_DIR = "lib";

interface Manifest {
  [id: string]: { version: string; global: string; file: string; sha256: string };
}

function manifest(): Manifest {
  return JSON.parse(readFileSync(path.join(ANIMATION_LIBS_DIR, "manifest.json"), "utf8")) as Manifest;
}

function libs(): AnimationLib[] {
  const m = manifest();
  return [
    {
      id: "three",
      name: "three.js",
      global: "THREE",
      file: "three.min.js",
      version: m.three.version,
      about:
        "3D scenes (WebGL): meshes, lights, cameras, materials, shaders. Also on THREE: GLTFLoader, RoundedBoxGeometry, EffectComposer, RenderPass, UnrealBloomPass, ShaderPass, OutputPass, RoomEnvironment (soft studio light, no HDR file), GTAOPass (ambient occlusion), BokehPass (depth of field), SMAAPass, FXAAPass, SimplexNoise, BufferGeometryUtils, SkeletonUtils.",
    },
    {
      id: "matter",
      name: "Matter.js",
      global: "Matter",
      file: "matter.min.js",
      version: m.matter.version,
      about: "2D physics: bodies falling, colliding, stacking, bouncing, constraints. Simulate ahead of time in fixed steps (see the skill): the render seeks frames in any order.",
    },
    {
      id: "cannon",
      name: "cannon-es",
      global: "CANNON",
      file: "cannon-es.min.js",
      version: m.cannon.version,
      about: "3D physics to pair with three.js (World, Body, Box, Sphere, Plane, constraints). Same rule as Matter.js: pre-simulate in fixed steps with world.step(1 / FPS), never world.fixedStep() (it reads the real clock).",
    },
    {
      id: "d3",
      name: "D3",
      global: "d3",
      file: "d3.min.js",
      version: m.d3.version,
      about: "Data graphics as SVG: scales, axes, shapes, layouts (bars, lines, pies, treemaps, force). Drive it from the GSAP timeline, not from d3.transition/d3.timer.",
    },
    {
      id: "toy3d",
      name: "toy3d",
      global: "TOY",
      file: "toy3d.min.js",
      version: m.toy3d.version,
      needs: ["three"],
      about:
        "ChrisCut's \"toy 3D\" kit on three.js (copied with it; load three.min.js first): clay-look characters with faces, actions and IK hands, sets (pharmacy, room, studio, crowd), props, labels, a handheld camera that frames shots from words, quality tiers. TOY.film() builds a whole animation from a beat sheet (beats.json). See the chriscut-3d skill.",
    },
  ];
}

/** The libraries that come with the app. */
export function animationLibs(): AnimationLib[] {
  return libs();
}

export function animationLib(id: string): AnimationLib | undefined {
  return libs().find((l) => l.id === id);
}

/** The script of a library. */
export function libScript(id: AnimationLibId): Promise<Buffer> {
  const l = animationLib(id);
  if (!l) throw new Error(`Unknown library "${id}".`);
  return readFile(path.join(ANIMATION_LIBS_DIR, l.file));
}

export interface InstalledLib {
  id: AnimationLibId;
  global: string;
  /** Path inside the animation's folder (forward slashes), as `<script src>` writes it. */
  src: string;
  bytes: number;
  /** false: the file was already there with the same content. */
  written: boolean;
}

/**
 * Copies libraries into `<animation folder>/lib/`. `folder` is the
 * animation's folder (absolute, or relative to `projectDir`) and must be
 * inside the project folder.
 */
export async function installAnimationLibs(projectDir: string, folder: string, ids: string[]): Promise<{ folder: string; libs: InstalledLib[] }> {
  const root = path.resolve(projectDir);
  const dir = path.resolve(root, folder);
  const rel = path.relative(root, dir);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) throw new Error("The folder must be an animation folder inside the project folder.");
  const st = await stat(dir).catch(() => null);
  if (!st?.isDirectory()) throw new Error(`The folder does not exist: ${folder}. Create the animation's folder first.`);
  const chosen: AnimationLib[] = [];
  const add = (id: string) => {
    const l = animationLib(id);
    if (!l) throw new Error(`Unknown library "${id}". Available: ${libs().map((x) => x.id).join(", ")}.`);
    if (chosen.some((c) => c.id === l.id)) return;
    for (const n of l.needs ?? []) add(n);
    chosen.push(l);
  };
  for (const id of ids) add(id);
  if (!chosen.length) throw new Error("Name at least one library.");
  await mkdir(path.join(dir, LIB_DIR), { recursive: true });
  const out: InstalledLib[] = [];
  for (const l of chosen) {
    const body = await libScript(l.id);
    const file = path.join(dir, LIB_DIR, l.file);
    const same = existsSync(file) && createHash("sha1").update(await readFile(file)).digest("hex") === createHash("sha1").update(body).digest("hex");
    if (!same) await writeFile(file, body);
    out.push({ id: l.id, global: l.global, src: `${LIB_DIR}/${l.file}`, bytes: body.length, written: !same });
  }
  return { folder: rel.split(path.sep).join("/"), libs: out };
}
