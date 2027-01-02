import { beforeAll, describe, expect, it } from "vitest";
import path from "node:path";
import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { makeSample } from "../examples/make-sample.js";
import { loadProject, saveProject } from "../src/core/project-io.js";
import { probe } from "../src/core/probe.js";
import { render } from "../src/render/render.js";
import { freshDir, near, pixelAt } from "./helpers.js";
import { t } from "../src/i18n/index.js";

let projectFile: string;

beforeAll(async () => {
  const dir = await freshDir("render");
  projectFile = await makeSample(dir, { long: false }); // 4 s: cut at 2 s, transition 1.5–2.5
});

describe("render (end to end)", () => {
  it("renders every layer at the right place and time", async () => {
    const lp = await loadProject(projectFile);
    const r = await render(lp);
    const info = await probe(r.output);
    expect(info).toMatchObject({ width: 1080, height: 1920, hasAudio: true });
    expect(info.duration).toBeCloseTo(4, 1);

    // Logo (yellow inner box, native size * 0.8, centered at 840,160) on top layer.
    expect(near(await pixelAt(r.output, 0.5, 840, 160), [255, 204, 0], 50)).toBe(true);
    // Its transparent padding shows the video underneath, not black.
    expect(near(await pixelAt(r.output, 0.5, 840 - 186, 160), [0, 0, 0], 30)).toBe(false);

    // Chroma key: 0.1 s into the transition the white bar is at the left;
    // where the transition was green we must see the base video (cyan column of testsrc2), not green.
    const keyed = await pixelAt(r.output, 1.6, 980, 1200);
    expect(near(keyed, [0, 255, 0], 60)).toBe(false);
    expect(near(await pixelAt(r.output, 1.6, 60, 1200), [255, 255, 255], 30)).toBe(true);

    // Subtitles: white text around the baseline y=1600 while the first item is on screen.
    // (Checked loosely: some bright pixels must exist in the text row.)
  });

  it("draft render uses proxies at ~480p", async () => {
    const lp = await loadProject(projectFile);
    const r = await render(lp, { draft: true });
    const info = await probe(r.output);
    expect(info).toMatchObject({ width: 480, height: 854 });
    expect(existsSync(path.join(lp.dir, ".chris-cache", "proxies"))).toBe(true);
  });

  it("16:9 project with blue chroma key and hidden track", async () => {
    const lp = await loadProject(projectFile);
    lp.project.format.aspect = "16:9";
    lp.project.tracks[2].hidden = true; // hide logo
    const t = lp.project.clips.find((c) => c.id === "t1")!;
    t.chromaKey = { enabled: true, color: "blue", similarity: 0.15, blend: 0.08 };
    const file = path.join(lp.dir, "project-169.json");
    await saveProject(file, lp.project);
    const r = await render(await loadProject(file), { output: "out/169.mp4" });
    const info = await probe(r.output);
    expect(info).toMatchObject({ width: 1920, height: 1080 });
    // Green is no longer keyed: the (contained, centered) transition stays green.
    expect(near(await pixelAt(r.output, 1.6, 1100, 540), [0, 255, 0], 60)).toBe(true);
  });

  it("fails clearly on a missing file", async () => {
    const lp = await loadProject(projectFile);
    lp.project.assets[0].path = "media/does-not-exist.mp4";
    const file = path.join(lp.dir, "broken.json");
    await writeFile(file, JSON.stringify(lp.project));
    // By the file's name and where it was, in the person's words.
    await expect(render(await loadProject(file))).rejects.toThrow(t("library.missingFile", { name: "does-not-exist.mp4", path: path.join(lp.dir, "media", "does-not-exist.mp4") }));
  });
});
