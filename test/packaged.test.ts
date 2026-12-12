/**
 * Packaging: what stays outside app.asar (scripts/asar-unpack.cjs), the path
 * mapping (src/core/unpacked.ts) and the Windows installer's slides
 * (build/installer-slides, scripts/installer-slides.ts).
 *
 * The packaged app (electron-builder's output, with the code in app.asar):
 * what other programs open must come from app.asar.unpacked
 * (scripts/asar-unpack.cjs, src/core/unpacked.ts). Opens a project and runs
 * the parts that start other programs: a draft render with animated subtitles
 * (the HyperFrames CLI, Chrome and ffmpeg), "Remove background" (onnxruntime
 * and the MODNet model) and a Remotion build (esbuild and the page runtime).
 *
 * Runs only when CHRISCUT_PACKAGED_APP names the packaged executable, e.g.
 *   npx electron-builder --linux dir
 *   CHRISCUT_PACKAGED_APP=release/linux-unpacked/chriscut xvfb-run -a npx vitest run test/packaged.test.ts
 * (needs a display, like test/desktop.test.ts).
 */
import { afterAll, describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { cp, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { _electron as electron, type ElectronApplication } from "playwright";
import { makeSample } from "../examples/make-sample.js";
import { unpackedPath } from "../src/core/unpacked.js";
import type { CutoutStatus, JobSummary, ProjectSnapshot } from "../src/server/types.js";
import { freshDir } from "./helpers.js";

const EXE = process.env.CHRISCUT_PACKAGED_APP ? path.resolve(process.env.CHRISCUT_PACKAGED_APP) : "";
const ROOT = path.resolve(import.meta.dirname, "..");

describe("packaging", () => {
  it("unpackedPath: a path inside app.asar → its unpacked copy, when there is one", async () => {
    const dir = await freshDir("packaging");
    const res = path.join(dir, "resources");
    await mkdir(path.join(res, "app.asar.unpacked", "bin"), { recursive: true });
    await writeFile(path.join(res, "app.asar.unpacked", "bin", "tool"), "");
    expect(unpackedPath(path.join(res, "app.asar", "bin", "tool"))).toBe(path.join(res, "app.asar.unpacked", "bin", "tool"));
    // Not unpacked: the archive's path stays (Electron's fs reads it); outside any archive: unchanged.
    expect(unpackedPath(path.join(res, "app.asar", "bin", "other"))).toBe(path.join(res, "app.asar", "bin", "other"));
    expect(unpackedPath(path.join(dir, "app.asarx", "bin", "tool"))).toBe(path.join(dir, "app.asarx", "bin", "tool"));
    expect(unpackedPath(path.join(res, "bin", "tool"))).toBe(path.join(res, "bin", "tool"));
  });

  it("asarUnpack: native code, the model, the Remotion page runtime and the HyperFrames CLI with its packages", () => {
    const { asarUnpack } = createRequire(import.meta.url)("../scripts/asar-unpack.cjs") as { asarUnpack: string[] };
    for (const p of ["**/*.node", "**/node_modules/onnxruntime-node/bin/**", "**/node_modules/@esbuild/**", "assets/models/**", "dist/remotion-page/**", "dist/core/**"]) expect(asarUnpack).toContain(p);
    for (const pkg of ["hyperframes", "puppeteer-core", "@puppeteer/browsers", "esbuild", "hono", "sharp"]) expect(asarUnpack).toContain(`node_modules/${pkg}/**`);
    // Every package the CLI needs is there (its dependencies, recursively).
    const hf = JSON.parse(readFileSync(path.join(ROOT, "node_modules", "hyperframes", "package.json"), "utf8")) as { dependencies: Record<string, string> };
    for (const dep of Object.keys(hf.dependencies)) expect(asarUnpack.some((p) => p.endsWith(`node_modules/${dep}/**`))).toBe(true);
  });

  it("the installer's slides: one RLE8 AVI per language, 400×150, that the animation control plays", async () => {
    for (const lang of ["en", "pt", "es", "zh"]) {
      const avi = await readFile(path.join(ROOT, "build", "installer-slides", `slides-${lang}.avi`));
      expect(avi.toString("latin1", 0, 4)).toBe("RIFF");
      expect(avi.toString("latin1", 8, 12)).toBe("AVI ");
      const strf = avi.indexOf("strf", 0, "latin1") + 8;
      // BITMAPINFOHEADER: width, height (bottom-up), 8 bits, BI_RLE8, 256 colors.
      expect([avi.readInt32LE(strf + 4), avi.readInt32LE(strf + 8), avi.readUInt16LE(strf + 14), avi.readUInt32LE(strf + 16), avi.readUInt32LE(strf + 32)]).toEqual([400, 150, 8, 1, 256]);
      expect(avi.indexOf("idx1", 0, "latin1")).toBeGreaterThan(0);
    }
  });
});

let app: ElectronApplication | undefined;
afterAll(async () => {
  await app?.close();
});

describe.skipIf(!EXE)("packaged app", () => {
  it("opens a project; renders, removes a background and compiles Remotion from app.asar", { timeout: 600_000 }, async () => {
    expect(existsSync(EXE)).toBe(true);
    const dir = await freshDir("packaged");
    const file = await makeSample(path.join(dir, "proj"), { long: false });
    await cp(path.join(ROOT, "test", "fixtures", "remotion-tarja"), path.join(dir, "proj", "animacoes", "tarja-rm"), { recursive: true });
    const settings = path.join(dir, "settings", "settings.json");
    await mkdir(path.dirname(settings), { recursive: true });
    await writeFile(settings, JSON.stringify({ onboarded: true }));
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v;
    Object.assign(env, { CHRISCUT_SETTINGS: settings, CHRISCUT_RECURSOS: path.join(dir, "rec"), CHRISCUT_AGENTS_SYSTEM: "0" });
    // ffmpeg from the installer's resources folder when it has one, else the machine's (Linux).
    delete env.CHRIS_FFMPEG;
    delete env.CHRIS_FFPROBE;
    app = await electron.launch({ executablePath: EXE, args: [file, "--no-sandbox"], env });

    const info = await app.evaluate(({ app }) => ({ packaged: app.isPackaged, appPath: app.getAppPath() }));
    expect(info.packaged).toBe(true);
    expect(path.basename(info.appPath)).toBe("app.asar");

    const w = await app.firstWindow();
    await w.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 60_000 });
    const base = new URL(w.url()).origin;
    const api = async <T,>(method: string, url: string, body?: unknown): Promise<T> => {
      const r = await fetch(base + url, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
      const text = await r.text();
      if (!r.ok) throw new Error(`${method} ${url}: ${r.status} ${text}`);
      return (text ? JSON.parse(text) : undefined) as T;
    };
    const snap = () => api<ProjectSnapshot>("GET", "/api/project");

    // A Remotion animation, "Remove background" on the b-roll and animated subtitles.
    const p = structuredClone((await snap()).project);
    p.assets.push({ id: "rm", type: "remotion", path: path.join("animacoes", "tarja-rm", "remotion.chris.json") } as (typeof p.assets)[number]);
    p.clips.find((c) => c.id === "c3")!.cutout = {};
    p.subtitles.style.animation = "palavra";
    await api("PUT", "/api/project", p);

    // Remotion: esbuild (the unpacked binary) compiles the animation and the page runtime (unpacked dist/).
    const build = await api<{ errors: unknown[]; bundle: string }>("GET", "/api/sequence/rm/build");
    expect(build.errors).toEqual([]);
    expect((await fetch(base + "/rm/_v/runtime.js")).status).toBe(200);

    // Draft render with animated subtitles: the HyperFrames CLI runs from app.asar.unpacked.
    const job = await api<JobSummary>("POST", "/api/render", { draft: true });
    let done: JobSummary | undefined;
    for (let i = 0; i < 2400 && !done; i++) {
      const j = await api<JobSummary>("GET", `/api/jobs/${job.id}`);
      if (j.status === "done" || j.status === "error" || j.status === "canceled") done = j;
      else await new Promise((r) => setTimeout(r, 250));
    }
    expect(done?.error).toBeUndefined();
    expect(done?.status).toBe("done");
    expect(existsSync((done!.result as { output: string }).output)).toBe(true);
    expect((await readdir(path.join(dir, "proj", ".chris-cache", "legendas"))).length).toBeGreaterThan(0);

    // "Remove background": onnxruntime (unpacked native code) reads the unpacked MODNet model.
    let cut: CutoutStatus | undefined;
    for (let i = 0; i < 2400; i++) {
      cut = (await snap()).cutout?.c3;
      if (cut?.state === "ready" || cut?.state === "error") break;
      await new Promise((r) => setTimeout(r, 250));
    }
    expect(cut).toMatchObject({ state: "ready" });
  });
});
