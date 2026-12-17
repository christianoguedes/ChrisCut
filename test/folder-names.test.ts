/**
 * Folders and files ChrisCut creates on disk are named in the app's language;
 * an existing one is found in any language (src/core/folder-names.ts,
 * src/server/localized-paths.ts).
 */
import { afterEach, describe, expect, it } from "vitest";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { folderName, folderNames, isFolderName } from "../src/core/folder-names.js";
import { localizedPath, localizedPaths } from "../src/server/localized-paths.js";
import { memoryFiles } from "../src/server/memory.js";
import { Recursos } from "../src/server/recursos.js";
import { ProbeCache } from "../src/core/probe.js";
import { getLocale, setLocale } from "../src/i18n/index.js";
import { freshDir } from "./helpers.js";

const start = getLocale();
afterEach(() => setLocale(start));

describe("folder names in the app's language", () => {
  it("each language has its own names; the app's language comes first", () => {
    expect(folderName("animations", "en-US")).toBe("animations");
    expect(folderName("animations", "pt-BR")).toBe("animacoes");
    expect(folderName("animations", "es")).toBe("animaciones");
    expect(folderName("animations", "zh-CN")).toBe("动画");
    expect(folderName("memory", "pt-BR")).toBe("memoria.md");
    expect(folderName("music", "pt-BR")).toBe("Músicas");
    expect(["en-US", "pt-BR", "es", "zh-CN"].map((l) => folderName("narration", l as never))).toEqual(["narration", "narracao", "narracion", "旁白"]);
    setLocale("es");
    expect(folderNames("animations")[0]).toBe("animaciones");
    expect(folderNames("animations")).toEqual(expect.arrayContaining(["animations", "animacoes", "动画"]));
    expect(isFolderName("resources", "RECURSOS")).toBe(true);
  });

  it("a new folder gets the app's language; an existing one in any language is used as it is", async () => {
    const dir = await freshDir("folder-names");
    setLocale("en-US");
    expect(localizedPath(dir, "animations")).toBe(path.join(dir, "animations"));
    // A project made in Portuguese, opened in English: its folder is found.
    await mkdir(path.join(dir, "animacoes"), { recursive: true });
    expect(localizedPath(dir, "animations")).toBe(path.join(dir, "animacoes"));
    // Its memory too.
    await writeFile(path.join(dir, "memoria.md"), "# notes");
    expect(memoryFiles(dir, dir).project).toBe(path.join(dir, "memoria.md"));
    // In Chinese, still the same folder (nothing new is created next to it).
    setLocale("zh-CN");
    expect(localizedPath(dir, "animations")).toBe(path.join(dir, "animacoes"));
    expect(localizedPath(dir, "attachments")).toBe(path.join(dir, "附件"));
    // Two languages on disk: the app's language first.
    await mkdir(path.join(dir, "动画"));
    expect(localizedPaths(dir, "animations")).toEqual([path.join(dir, "动画"), path.join(dir, "animacoes")]);
    expect(localizedPath(dir, "animations")).toBe(path.join(dir, "动画"));
  });

  it("resources: starter folders in the app's language; an old one keeps its name and its preset", async () => {
    const base = await freshDir("folder-names-res");
    setLocale("en-US");
    // An empty library gets the four starter folders, named in the app's language.
    const fresh = new Recursos(path.join(base, "New"), new ProbeCache());
    const s0 = await fresh.list(() => undefined);
    expect(s0.root.folders.map((f) => f.name).sort()).toEqual(["Bumpers", "Logos", "Music", "Transitions"].sort());
    expect(s0.root.folders.find((f) => f.name === "Transitions")!.own?.chromaKey?.enabled).toBe(true);
    // A library made in Portuguese: nothing new is created next to it, and its folders keep their presets.
    const dir = path.join(base, "Recursos");
    await mkdir(path.join(dir, "Músicas"), { recursive: true });
    await mkdir(path.join(dir, "Transições"), { recursive: true });
    await writeFile(path.join(dir, "Músicas", "old.mp3"), "");
    const r = new Recursos(dir, new ProbeCache());
    expect(await r.musicFolder()).toBe(path.join(dir, "Músicas"));
    const s = await r.list(() => undefined);
    expect(s.root.folders.map((f) => f.name).sort()).toEqual(["Músicas", "Transições"]);
    expect(s.root.folders.find((f) => f.name === "Músicas")!.own?.audio?.volume).toBe(0.3);
    expect(s.root.folders.find((f) => f.name === "Transições")!.own?.chromaKey?.color).toBe("green");
    expect(s.root.folders.find((f) => f.name === "Músicas")!.items.map((i) => i.path)).toEqual(["Músicas/old.mp3"]);
  });
});
