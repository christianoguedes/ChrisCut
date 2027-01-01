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
import { frameShotName, markedPictureName } from "../src/core/markup.js";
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
    expect(["en-US", "pt-BR", "es", "zh-CN"].map((l) => folderName("soundEffects", l as never))).toEqual(["Sound effects", "Efeitos sonoros", "Efectos de sonido", "音效"]);
    expect(["en-US", "pt-BR", "es", "zh-CN"].map((l) => folderName("narration", l as never))).toEqual(["narration", "narracao", "narracion", "旁白"]);
    expect(["en-US", "pt-BR", "es", "zh-CN"].map((l) => folderName("stills", l as never))).toEqual(["stills", "quadros", "fotogramas", "定格"]);
    expect(["en-US", "pt-BR", "es", "zh-CN"].map((l) => folderName("renderDraft", l as never))).toEqual(["draft", "rascunho", "borrador", "草稿"]);
    setLocale("es");
    expect(folderNames("animations")[0]).toBe("animaciones");
    expect(folderNames("animations")).toEqual(expect.arrayContaining(["animations", "animacoes", "动画"]));
    expect(isFolderName("resources", "RECURSOS")).toBe(true);
  });

  it("marked frames: file names in the app's language", () => {
    expect(frameShotName(147.5, 30, false, "en-US")).toBe("frame-00-02-27-15.png");
    expect(frameShotName(147.5, 30, true, "pt-BR")).toBe("quadro-00-02-27-15-marcado.png");
    expect(frameShotName(3725, 25, true, "es")).toBe("fotograma-01-02-05-00-marcado.png");
    expect(frameShotName(1, 30, true, "zh-CN")).toBe("帧-00-00-01-00-标注.png");
    expect(markedPictureName("anexos/foto.jpg", "pt-BR")).toBe("foto-marcado.png");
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

  it("resources: new subfolders in the app's language; old ones listed too", async () => {
    const dir = path.join(await freshDir("folder-names-res"), "Recursos");
    await mkdir(path.join(dir, "Músicas"), { recursive: true });
    await writeFile(path.join(dir, "Músicas", "old.mp3"), "");
    setLocale("en-US");
    const r = new Recursos(dir, new ProbeCache());
    await r.ensureFolders();
    // Music exists in Portuguese: kept; the others are created in English.
    expect(r.folderOf("musicas")).toBe(path.join(dir, "Músicas"));
    expect(r.folderOf("transicoes")).toBe(path.join(dir, "Transitions"));
    await mkdir(path.join(dir, "Music"));
    await writeFile(path.join(dir, "Music", "new.mp3"), "");
    const s = await r.list(() => undefined);
    expect(s.categories.find((c) => c.id === "musicas")!.items.map((i) => i.path).sort()).toEqual(["Music/new.mp3", "Músicas/old.mp3"]);
  });
});
