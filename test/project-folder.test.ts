/** "New project" on the start screen: a folder named after the project becomes its place. */
import { describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { createProjectFolder } from "../src/core/project-io.js";
import { freshDir } from "./helpers.js";

describe("createProjectFolder", () => {
  it("creates <parent>/<name>/<name>.chris and never overwrites", async () => {
    const parent = await freshDir("project-folder");
    const r = await createProjectFolder(parent, "  Minha   Série ", "4:5");
    const dir = path.join(parent, "Minha Série");
    expect(r).toEqual({ file: path.join(dir, "Minha Série.chris"), dir });
    const p = JSON.parse(await readFile(path.join(dir, "Minha Série.chris"), "utf8"));
    expect(p).toMatchObject({ name: "Minha Série", format: { aspect: "4:5", fps: 30 } });

    // Again with the same name: the existing project is named, nothing is written.
    await writeFile(path.join(dir, "Minha Série.chris"), JSON.stringify({ ...p, name: "kept" }));
    expect(await createProjectFolder(parent, "Minha Série")).toEqual({ existing: path.join(dir, "Minha Série.chris"), dir });
    expect(JSON.parse(await readFile(path.join(dir, "Minha Série.chris"), "utf8")).name).toBe("kept");

    // Characters a file name cannot hold are replaced in the folder and file names, not in the project's name.
    const odd = await createProjectFolder(parent, "Vídeo: parte 1/2");
    expect("file" in odd && existsSync(odd.file)).toBe(true);
    expect(path.dirname(odd.dir)).toBe(parent);

    // A custom resolution goes in the format.
    const wide = await createProjectFolder(parent, "Larga", "16:9", { size: { width: 2560, height: 1080 } });
    expect("file" in wide && JSON.parse(await readFile(wide.file, "utf8")).format).toMatchObject({ aspect: "16:9", width: 2560, height: 1080 });
  });
});
