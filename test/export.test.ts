/**
 * Project export: the plan (used ranges, margin,
 * merging, clip offsets, relative paths, unused media) and real exports
 * through the server, in both media modes, reopened and rendered.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { copyFile, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { makeSample } from "../examples/make-sample.js";
import { mergeRanges, normalizeExportOptions, rewriteProject, safeFileName, usedSourceRanges, type ExportPlanSummary, type ExportResult } from "../src/core/export-plan.js";
import { runFfmpeg } from "../src/core/ffmpeg.js";
import { loadProject, resolveLoaded } from "../src/core/project-io.js";
import { probe, ProbeCache } from "../src/core/probe.js";
import { proxyPath } from "../src/core/proxy.js";
import { parseProject, type Project } from "../src/schema/project.js";
import { render } from "../src/render/render.js";
import { buildExport } from "../src/server/export-project.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import { freshDir } from "./helpers.js";
import { t } from "../src/i18n/index.js";

const src = (kind: "video" | "audio" | "image", duration: number) => ({ kind, duration, width: 100, height: 100, hasAudio: kind !== "image" });

describe("export plan (pure)", () => {
  it("adds the margin, clamps to the media, snaps to frames and merges", () => {
    expect(mergeRanges([{ start: 2, end: 3 }], { margin: 1, duration: 10 })).toEqual([{ start: 1, end: 4 }]);
    expect(mergeRanges([{ start: 0.5, end: 9.5 }], { margin: 1, duration: 10 })).toEqual([{ start: 0, end: 10 }]);
    // Overlapping after the margin → one range; far apart → two.
    expect(mergeRanges([{ start: 1, end: 2 }, { start: 3, end: 4 }, { start: 20, end: 21 }], { margin: 0.6, duration: 30 })).toEqual([
      { start: 0.4, end: 4.6 },
      { start: 19.4, end: 21.6 },
    ]);
    expect(mergeRanges([{ start: 3, end: 4 }, { start: 1, end: 2 }], { margin: 0, duration: 30 })).toEqual([
      { start: 1, end: 2 },
      { start: 3, end: 4 },
    ]);
    // Start snapped down to a frame boundary (30 fps).
    const [r] = mergeRanges([{ start: 1.01, end: 2 }], { margin: 0, duration: 30, fps: 30 });
    expect(r.start).toBeCloseTo(1, 6);
  });

  it("counts the extra footage of cross dissolves as used", () => {
    const p = parseProject({
      assets: [
        { id: "a", type: "video", path: "a.mp4" },
        { id: "m", type: "audio", path: "m.mp3" },
        { id: "img", type: "image", path: "i.png" },
      ],
      tracks: [{ id: "v1" }, { id: "v2" }],
      clips: [
        { id: "c1", asset: "a", track: "v1", start: 0, in: 0, out: 2 },
        { id: "c2", asset: "a", track: "v1", start: 2, in: 2, out: 4, transitionIn: { duration: 1 } },
        { id: "c3", asset: "a", track: "v2", start: 5, in: 30, out: 31 },
        { id: "m1", asset: "m", track: "v2", start: 0, in: 10, duration: 3 },
        { id: "i1", asset: "img", track: "v2", start: 0, duration: 3 },
      ],
    });
    const sources = new Map([
      ["a", src("video", 60)],
      ["m", src("audio", 120)],
      ["img", src("image", 0)],
    ]);
    const r = usedSourceRanges(p, sources);
    expect(r.get("a")).toEqual([
      { start: 0, end: 2.5 },
      { start: 1.5, end: 4 },
      { start: 30, end: 31 },
    ]);
    expect(r.get("m")).toEqual([{ start: 10, end: 13 }]);
    expect(r.has("img")).toBe(false);
  });

  it("rewrites clips onto the trimmed pieces with shifted in/out", () => {
    const p = parseProject({
      assets: [
        { id: "a", type: "video", path: "/x/a.mp4", credit: "Fulano" },
        { id: "u", type: "image", path: "/x/u.png" },
      ],
      tracks: [{ id: "v1" }],
      clips: [
        { id: "c1", asset: "a", track: "v1", start: 0, in: 1, out: 3 },
        { id: "c2", asset: "a", track: "v1", start: 3, in: 30.5, duration: 1 },
        { id: "c3", asset: "a", track: "v1", start: 4, in: 55 }, // plays to the end of the source
      ],
      subtitles: { items: [{ start: 0, end: 1, text: "oi" }] },
    });
    const next = rewriteProject(
      p,
      new Map([
        [
          "a",
          {
            kind: "trim",
            pieces: [
              { id: "a_1", path: "media/a_trecho1.mp4", start: 0, end: 4 },
              { id: "a_2", path: "media/a_trecho2.mp4", start: 29.5, end: 32.5 },
              { id: "a_3", path: "media/a_trecho3.mp4", start: 54, end: 60 },
            ],
          },
        ],
        ["u", { kind: "drop" }],
      ]),
      { sources: new Map([["a", src("video", 60)]]), subtitlesSource: "legendas/x.srt" },
    );
    expect(next.assets.map((a) => [a.id, a.path, a.credit])).toEqual([
      ["a_1", "media/a_trecho1.mp4", "Fulano"],
      ["a_2", "media/a_trecho2.mp4", "Fulano"],
      ["a_3", "media/a_trecho3.mp4", "Fulano"],
    ]);
    expect(next.clips.map((c) => [c.asset, c.in, c.out, c.duration])).toEqual([
      ["a_1", 1, 3, undefined],
      ["a_2", 1, undefined, 1],
      ["a_3", 1, 6, undefined],
    ]);
    expect(next.subtitles.source).toBe("legendas/x.srt");
    // The original is untouched.
    expect(p.clips[0].asset).toBe("a");
    expect(() => parseProject(next)).not.toThrow();
  });

  it("normalizes options and file names", () => {
    const o = normalizeExportOptions({ mode: "trim", margin: 99, groups: { video: false } });
    expect(o).toMatchObject({ mode: "trim", margin: 10, includeUnused: false, zip: false });
    expect(o.groups).toMatchObject({ video: false, audio: true, memory: true });
    expect(normalizeExportOptions(undefined)).toMatchObject({ mode: "copy", margin: 1 });
    expect(safeFileName('Meu: vídeo? "final". ')).toBe("Meu_ vídeo_ _final_");
    expect(safeFileName("con")).toBe("projeto");
  });
});

describe("export (files)", () => {
  let dir: string;
  let file: string;
  let srv: RunningServer;
  let original: string;
  const api = (p: string, body?: unknown) =>
    fetch(srv.url + p, body === undefined ? undefined : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

  async function waitJob(id: string): Promise<{ status: string; error?: string; result?: unknown }> {
    for (;;) {
      const j = await (await api(`/api/jobs/${id}`)).json();
      if (!["queued", "running"].includes(j.status)) return j;
      await new Promise((r) => setTimeout(r, 200));
    }
  }

  beforeAll(async () => {
    dir = await freshDir("export");
    const projDir = path.join(dir, "projeto");
    await mkdir(projDir, { recursive: true });
    file = await makeSample(projDir, { long: false, animated: true });
    // Music (10 s, 2 s used), an unused image, a HyperFrames animation, memory, a render, a transcript, a font.
    await runFfmpeg(["-f", "lavfi", "-i", "sine=frequency=300:sample_rate=48000:duration=10", "-c:a", "libmp3lame", path.join(projDir, "media", "musica.mp3")]);
    await copyFile(path.join(projDir, "media", "logo.png"), path.join(projDir, "media", "sobra.png"));
    const hf = path.join(dir, "animacao-titulo");
    await mkdir(path.join(hf, "assets"), { recursive: true });
    await writeFile(path.join(hf, "index.html"), '<html><body><div data-composition-id="t" data-width="200" data-height="100" data-duration="2"></div></body></html>');
    await writeFile(path.join(hf, "assets", "estilo.css"), "body{}");
    await writeFile(path.join(projDir, "memoria.md"), "# Memória\n- usar cortes secos\n");
    await mkdir(path.join(projDir, "out"), { recursive: true });
    await copyFile(path.join(projDir, "media", "broll.mp4"), path.join(projDir, "out", "antigo.mp4"));
    await new Promise((r) => setTimeout(r, 20));
    await copyFile(path.join(projDir, "media", "bruto.mp4"), path.join(projDir, "out", "render.mp4"));
    await mkdir(path.join(projDir, ".chris-cache", "transcricoes"), { recursive: true });
    await writeFile(path.join(projDir, ".chris-cache", "transcricoes", "bruto.json"), '{"assetId":"bruto"}');
    const p = JSON.parse(await readFile(file, "utf8"));
    p.assets.push(
      { id: "musica", type: "audio", path: "media/musica.mp3", credit: "Música de teste" },
      { id: "sobra", type: "image", path: "media/sobra.png" },
      { id: "titulo", type: "hyperframes", path: hf },
    );
    p.tracks.push({ id: "a1", name: "Música" });
    p.clips.push({ id: "m1", asset: "musica", track: "a1", start: 0, in: 5, out: 7, audio: { volume: 0.5 } });
    await writeFile(file, JSON.stringify(p, null, 2));
    // The animation's render is already cached (the server would otherwise render it).
    const hfInfo = await probe(hf);
    await mkdir(path.dirname(proxyPath(projDir, hfInfo)), { recursive: true });
    await writeFile(proxyPath(projDir, hfInfo), "webm");
    original = await readFile(file, "utf8");
    srv = await startServer({ projectFile: file, port: 0, log: false });
  });
  afterAll(async () => srv?.close());

  it("plans without writing: groups, sizes, renders and warnings", async () => {
    const d = (await (await api("/api/export/plan", {})).json()) as ExportPlanSummary;
    expect(d.groups.find((x) => x.key === "renders")!.selected).toBe(false); // exported videos start unticked
    expect(d.groups.filter((x) => x.key !== "renders").every((x) => x.selected)).toBe(true);
    const r = await api("/api/export/plan", { options: { groups: { audio: false, renders: true } } });
    expect(r.status).toBe(200);
    const s = (await r.json()) as ExportPlanSummary;
    expect(s.defaultFolderName).toBe(t("exportSrv.name", { name: "Exemplo" }));
    const g = Object.fromEntries(s.groups.map((x) => [x.key, x]));
    expect(g.video).toMatchObject({ count: 3, empty: false, selected: true, usedAssets: 3 });
    expect(g.image).toMatchObject({ count: 1, usedAssets: 1 }); // the unused PNG stays out
    expect(g.hyperframes).toMatchObject({ count: 0, empty: true }); // the animation is not on the timeline
    expect(g.audio).toMatchObject({ count: 1, selected: false, usedAssets: 1 });
    expect(g.subtitles.count).toBe(1);
    expect(g.memory.count).toBe(1);
    expect(g.transcripts.count).toBe(1);
    expect(g.renders.count).toBe(2);
    // Most recent render checked by default.
    expect(s.renders.map((x) => [x.path, x.selected])).toEqual([
      ["render.mp4", true],
      ["antigo.mp4", false],
    ]);
    expect(s.warnings.join("\n")).toMatch(/Audio\/music won't be taken/);
    expect(s.files.some((f) => f.group === "audio")).toBe(false);
    expect(s.totalBytes).toBe(s.files.reduce((n, f) => n + f.bytes, 0));

    const all = (await (await api("/api/export/plan", { options: { includeUnused: true } })).json()) as ExportPlanSummary;
    expect(all.groups.find((x) => x.key === "image")!.count).toBe(2);
    expect(all.groups.find((x) => x.key === "hyperframes")!.count).toBe(1);
    expect(all.files.find((f) => f.group === "hyperframes")!.dest).toBe("animations/animacao-titulo");
  });

  it("exports whole files into a self-contained folder that opens and renders", async () => {
    const dest = path.join(dir, "destino");
    const job = await (await api("/api/export", { dest, options: { includeUnused: true, groups: { renders: true }, renders: ["render.mp4", "antigo.mp4"] } })).json();
    expect(job.type).toBe("export");
    const done = await waitJob(job.id);
    expect(done.status, done.error).toBe("done");
    const res = done.result as Required<ExportResult>;
    expect(res.dir).toBe(path.join(dest, t("exportSrv.name", { name: "Exemplo" })));
    expect(res.zip).toBeUndefined();
    // The exported project file is "<project name>.chris".
    expect(res.project).toBe(path.join(res.dir, "Exemplo.chris"));
    expect(existsSync(path.join(res.dir, "project.json"))).toBe(false);

    // The opened project is untouched.
    expect(await readFile(file, "utf8")).toBe(original);

    const lp = await loadProject(res.project);
    const p = lp.project;
    for (const a of p.assets) {
      if (a.type !== "hyperframes") {
        expect(path.isAbsolute(a.path), a.path).toBe(false);
        expect(a.path).not.toContain("\\");
      }
      expect(existsSync(path.resolve(lp.dir, a.path)), a.path).toBe(true);
    }
    expect(p.assets.find((a) => a.id === "titulo")!.path).toBe("animations/animacao-titulo/index.html");
    expect(existsSync(path.join(res.dir, "animations", "animacao-titulo", "assets", "estilo.css"))).toBe(true);
    // Same fingerprint in the copy: the cached render comes along, no new HyperFrames render needed.
    expect(existsSync(proxyPath(res.dir, await probe(path.join(res.dir, "animations", "animacao-titulo"))))).toBe(true);
    expect(p.assets.find((a) => a.id === "musica")).toMatchObject({ path: "media/musica.mp3", credit: "Música de teste" });
    expect(p.assets.find((a) => a.id === "sobra")!.path).toBe("media/sobra.png");
    expect(p.clips).toEqual((await loadProject(file)).project.clips);
    expect(p.subtitles.source).toBe("subtitles/Exemplo.srt");
    expect(await readFile(path.join(res.dir, "subtitles", "Exemplo.srt"), "utf8")).toMatch(/Olá! Este é o ChrisCut/);
    expect(await readFile(path.join(res.dir, "memory.md"), "utf8")).toMatch(/cortes secos/);
    expect((await readdir(path.join(res.dir, "renders"))).sort()).toEqual(["antigo.mp4", "render.mp4"]);
    expect(existsSync(path.join(res.dir, ".chris-cache", "transcripts", "bruto.json"))).toBe(true);

    // A second export never overwrites the first one.
    const again = await waitJob((await (await api("/api/export", { dest, options: { groups: { renders: false } } })).json()).id);
    expect((again.result as ExportResult).dir).toBe(path.join(dest, "Exemplo - exported (2)"));
  });

  it("trims media to the used parts plus the margin and keeps the edit identical", async () => {
    const dest = path.join(dir, "destino-corte");
    const job = await (
      await api("/api/export", { dest, folderName: "Cortado", options: { mode: "trim", margin: 0.5, groups: { renders: false, transcripts: false } } })
    ).json();
    const done = await waitJob(job.id);
    expect(done.status, done.error).toBe("done");
    const res = done.result as Required<ExportResult>;
    const lp = await loadProject(res.project);
    const p: Project = lp.project;
    const orig = (await loadProject(file)).project;

    // bruto (4 s): c1 0–2 and c2 2–4 with a 1 s dissolve use all of it → one piece, same offsets.
    const bruto = p.assets.find((a) => a.id === "bruto")!;
    expect(bruto.path).toBe("media/bruto_trecho.mp4");
    const bi = await probe(path.join(res.dir, "media", "bruto_trecho.mp4"));
    expect(bi).toMatchObject({ kind: "video", width: 1080, height: 1920, hasAudio: true });
    expect(bi.duration).toBeCloseTo(4, 1);
    expect(p.clips.find((c) => c.id === "c2")).toMatchObject({ asset: "bruto", in: 2, out: 4 });

    // broll (6 s, 0.5–2.5 used) → 0–3 with the margin; c3 now starts 0.5 s into it.
    const broll = await probe(path.join(res.dir, "media", "broll_trecho.mp4"));
    expect(broll.duration).toBeCloseTo(3, 1);
    expect(p.clips.find((c) => c.id === "c3")).toMatchObject({ asset: "broll", in: 0.5, out: 2.5 });

    // Music (10 s, 5–7 used) → 4.5–7.5 as AAC; the clip keeps its volume.
    const mus = await probe(path.join(res.dir, "media", "musica_trecho.m4a"));
    expect(mus).toMatchObject({ kind: "audio", audioCodec: "aac" });
    expect(mus.duration).toBeCloseTo(3, 1);
    expect(p.clips.find((c) => c.id === "m1")).toMatchObject({ asset: "musica", in: 0.5, out: 2.5, audio: { volume: 0.5 } });
    expect(p.assets.find((a) => a.id === "musica")!.credit).toBe("Música de teste");

    // Images are copied as they are; unused media stays out.
    expect(p.assets.find((a) => a.id === "logo")!.path).toBe("media/logo.png");
    expect(p.assets.some((a) => a.id === "sobra" || a.id === "titulo")).toBe(false);

    // Same timeline: same clip times on the timeline, same length.
    const a = await resolveLoaded(lp, new ProbeCache());
    expect(a.timeline.duration).toBeCloseTo(4, 2);
    expect(p.clips.map((c) => [c.id, c.start, c.track])).toEqual(orig.clips.map((c) => [c.id, c.start, c.track]));
    expect(a.timeline.dissolves).toHaveLength(1);

    // It renders (draft).
    const r = await render(lp, { draft: true });
    expect((await probe(r.output)).duration).toBeCloseTo(4, 1);

    // The original project is untouched.
    expect(await readFile(file, "utf8")).toBe(original);
  });

  it("exports as a single .zip, leaving no folder behind", async () => {
    const dest = path.join(dir, "destino-zip");
    const run = async () => {
      const job = await (
        await api("/api/export", { dest, folderName: "Cortado", options: { mode: "trim", margin: 0.5, zip: true, groups: { renders: false, transcripts: false } } })
      ).json();
      const done = await waitJob(job.id);
      expect(done.status, done.error).toBe("done");
      return done.result as ExportResult;
    };
    const res = await run();
    expect(res.zip).toBe(path.join(dest, "Cortado.zip"));
    expect(res.dir).toBeUndefined();
    expect(res.project).toBeUndefined();
    // Only the .zip: the staging folder is gone.
    expect(await readdir(dest)).toEqual(["Cortado.zip"]);
    // A second export never overwrites the first one.
    const again = await run();
    expect(again.zip).toBe(path.join(dest, "Cortado (2).zip"));
    expect((await readdir(dest)).sort()).toEqual(["Cortado (2).zip", "Cortado.zip"]);

    const unzip = ["/usr/bin/unzip", "/usr/local/bin/unzip"].find((u) => existsSync(u));
    if (unzip) {
      const list = execFileSync(unzip, ["-l", res.zip!], { encoding: "utf8" });
      expect(list).toContain("Cortado/Exemplo.chris");
      expect(list).toContain("Cortado/media/bruto_trecho.mp4");
      execFileSync(unzip, ["-tq", res.zip!]); // throws on a bad CRC
      expect(execFileSync(unzip, ["-l", again.zip!], { encoding: "utf8" })).toContain("Cortado (2)/Exemplo.chris");
      // Unzipped, it opens and keeps the trimmed edit.
      const out = path.join(dir, "unzipped");
      execFileSync(unzip, ["-q", res.zip!, "-d", out]);
      const lp = await loadProject(path.join(out, "Cortado", "Exemplo.chris"));
      expect(lp.project.clips.find((c) => c.id === "c3")).toMatchObject({ asset: "broll", in: 0.5, out: 2.5 });
    }
    expect(await readFile(file, "utf8")).toBe(original);
  });

  it("removes the staging folder when a .zip export is canceled", async () => {
    const dest = path.join(dir, "destino-cancelado");
    const job = await (await api("/api/export", { dest, options: { mode: "trim", zip: true } })).json();
    await api(`/api/jobs/${job.id}/cancel`, {});
    const done = await waitJob(job.id);
    expect(done.status).toBe("canceled");
    await expect.poll(async () => (await readdir(dest).catch(() => [])).length).toBe(0);
  });

  it("keeps the original paths of groups left out", async () => {
    const lp = await loadProject(file);
    const built = await buildExport(lp, new ProbeCache(), { groups: { video: false } });
    const bruto = built.project.assets.find((a) => a.id === "bruto")!;
    expect(bruto.path).toBe(path.join(lp.dir, "media", "bruto.mp4"));
    expect(built.summary.warnings.some((w) => w.startsWith("Videos won't be taken: 3"))).toBe(true);
  });

  it("the edit digest travels only with the project memory", async () => {
    const lp = await loadProject(file);
    const digest = { v: 1 as const, id: "eabcdefgh", key: "k", first: 1, at: 1, rendered: 1, renders: 1, summary: "pedido reescrito" };
    const withDigest = { ...lp, project: { ...lp.project, digest } };
    expect((await buildExport(withDigest, new ProbeCache(), { groups: { memory: false } })).project.digest).toBeUndefined();
    expect((await buildExport(withDigest, new ProbeCache(), { groups: { memory: true } })).project.digest).toEqual(digest);
  });

  it("refuses an export without a destination", async () => {
    const r = await api("/api/export", { dest: "pasta-relativa" });
    expect(r.status).toBe(400);
  });
});
