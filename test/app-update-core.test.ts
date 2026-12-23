/**
 * The updater's pure part (src/core/app-update.ts, docs/PLAN-AUTO-UPDATE.md):
 * versions, the release notes (every file of release-notes/), the notice, the
 * highlights in the person's language, the versions skipped, "What's new" once,
 * the manifest and the index's paths.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  compareVersions,
  highlightsIn,
  isNewer,
  isVersion,
  MAX_HIGHLIGHTS,
  newResources,
  noticeKind,
  notesLang,
  ReleaseNotesSchema,
  safeEntryPath,
  skippedVersions,
  UPDATE_RESOURCES,
  UpdateManifestSchema,
  versionResources,
  whatsNewDue,
  type UpdateResourceView,
} from "../src/core/app-update.js";
import { highlight } from "./fake-release.js";
import { MESSAGES } from "../src/i18n/messages/index.js";

const ROOT = path.resolve(import.meta.dirname, "..");

describe("versions", () => {
  it("are compared by number, not by text", () => {
    expect(isVersion("0.6.0")).toBe(true);
    expect(isVersion("v0.6.0")).toBe(false);
    expect(isVersion("0.6")).toBe(false);
    expect(compareVersions("0.10.0", "0.9.9")).toBe(1);
    expect(compareVersions("1.0.0", "1.0.0")).toBe(0);
    expect(isNewer("0.6.1", "0.6.0")).toBe(true);
    expect(isNewer("0.6.0", "0.6.0")).toBe(false);
    expect(["0.5.0", "0.10.0", "0.6.2"].sort(compareVersions)).toEqual(["0.5.0", "0.6.2", "0.10.0"]);
  });

  it("the skipped ones lie strictly between the installed and the latest, newest first", () => {
    expect(skippedVersions(["0.8.0", "0.7.1", "0.7.0", "0.6.0", "0.5.0"], "0.6.0", "0.8.0")).toEqual(["0.7.1", "0.7.0"]);
    expect(skippedVersions(["0.7.0"], "0.6.0", "0.7.0")).toEqual([]);
  });
});

describe("release notes", () => {
  it("every file of release-notes/ has the four languages, at most six highlights and known models", () => {
    const dir = path.join(ROOT, "release-notes");
    const files = readdirSync(dir).filter((f) => f.endsWith(".json"));
    expect(files).toContain("next.json");
    for (const f of files) {
      expect(f === "next.json" || isVersion(f.replace(/\.json$/, "")), `${f}: next.json or <version>.json`).toBe(true);
      const parsed = ReleaseNotesSchema.safeParse(JSON.parse(readFileSync(path.join(dir, f), "utf8")));
      expect(parsed.success, `${f}: ${parsed.error?.message}`).toBe(true);
      for (const h of parsed.data!.highlights) for (const l of ["en", "pt", "es", "zh"] as const) expect(h.title[l].length, `${f} ${h.title.en} (${l})`).toBeLessThanOrEqual(60);
    }
  });

  it("refuses a missing language, too many highlights and an unknown model", () => {
    const one = highlight("A");
    expect(ReleaseNotesSchema.safeParse({ highlights: [{ ...one, title: { en: "A", pt: "A", es: "A" } }] }).success).toBe(false);
    expect(ReleaseNotesSchema.safeParse({ highlights: Array.from({ length: MAX_HIGHLIGHTS + 1 }, (_, i) => highlight(`H${i}`)) }).success).toBe(false);
    expect(ReleaseNotesSchema.safeParse({ resources: ["elevenlabs"] }).success).toBe(false);
    expect(ReleaseNotesSchema.parse({})).toEqual({ important: false, highlights: [], resources: [] });
    // Each has its name in the notices (the start screen reads it as `appUpdate.res.<id>`).
    expect(UPDATE_RESOURCES.filter((id) => !(`appUpdate.res.${id}` in MESSAGES))).toEqual([]);
    expect(UPDATE_RESOURCES).toEqual(expect.arrayContaining(["whisperModel", "reframeModel", "faceModel", "footageModel", "meaningModel"]));
  });

  it("the notice: important, new features, or fixes only", () => {
    expect(noticeKind(ReleaseNotesSchema.parse({}))).toBe("fixes");
    expect(noticeKind(ReleaseNotesSchema.parse({ highlights: [highlight("A")] }))).toBe("features");
    expect(noticeKind(ReleaseNotesSchema.parse({ important: true }))).toBe("important");
  });

  it("the highlights in the person's language, the first ones for the notice", () => {
    const notes = ReleaseNotesSchema.parse({ highlights: [highlight("A"), highlight("B"), highlight("C"), highlight("D")] });
    expect(notesLang("pt-BR")).toBe("pt");
    expect(notesLang("zh-CN")).toBe("zh");
    expect(notesLang("fr-FR")).toBe("en");
    expect(highlightsIn(notes, "pt-BR", 3).map((h) => h.title)).toEqual(["A (pt)", "B (pt)", "C (pt)"]);
    expect(highlightsIn(notes, "en-US").map((h) => h.text)).toEqual(["A: more", "B: more", "C: more", "D: more"]);
  });
});

describe("What's new", () => {
  const withHighlights = ReleaseNotesSchema.parse({ highlights: [highlight("A")] });
  const fixes = ReleaseNotesSchema.parse({});
  it("is shown once per version with highlights, never on a fresh install", () => {
    // Updated from 0.5.0 (which had no record): shown.
    expect(whatsNewDue({ current: "0.6.0", onboarded: true, notes: withHighlights })).toBe("show");
    // A fresh install: recorded silently.
    expect(whatsNewDue({ current: "0.6.0", onboarded: false, notes: withHighlights })).toBe("record");
    // Already seen.
    expect(whatsNewDue({ seen: "0.6.0", current: "0.6.0", onboarded: true, notes: withHighlights })).toBe("none");
    // A version of fixes: recorded, no screen.
    expect(whatsNewDue({ seen: "0.6.0", current: "0.6.1", onboarded: true, notes: fixes })).toBe("record");
    expect(whatsNewDue({ seen: "0.6.0", current: "0.7.0", onboarded: true, notes: withHighlights })).toBe("show");
    // Notes that could not be read count as fixes.
    expect(whatsNewDue({ seen: "0.6.0", current: "0.7.0", onboarded: true, notes: null })).toBe("record");
  });

  it("offers the version's models not downloaded yet", () => {
    const notes = ReleaseNotesSchema.parse({ resources: ["meaningModel", "faceModel"] });
    const res: UpdateResourceView[] = [
      { id: "faceModel", size: 5e6, installed: true },
      { id: "meaningModel", size: 345e6, installed: false },
      { id: "footageModel", size: 755e6, installed: false },
    ];
    expect(versionResources(notes, res).map((r) => r.id)).toEqual(["meaningModel", "faceModel"]);
    expect(newResources(notes, res).map((r) => r.id)).toEqual(["meaningModel"]);
  });
});

describe("update.json and the index", () => {
  it("the manifest is checked", () => {
    const asset = { name: "ChrisCut-0.6.0-win32-x64.pack", size: 10, sha256: "a".repeat(64) };
    const m = {
      format: 1,
      version: "0.6.0",
      date: "2026-12-20",
      notes: {},
      url: "https://github.com/christianoguedes/ChrisCut/releases/tag/v0.6.0",
      download: "https://github.com/christianoguedes/ChrisCut/releases/download/v0.6.0/",
      platforms: { "win32-x64": { pack: asset, index: { ...asset, name: "ChrisCut-0.6.0-win32-x64.index.json.gz" } } },
    };
    expect(UpdateManifestSchema.safeParse(m).success).toBe(true);
    expect(UpdateManifestSchema.safeParse({ ...m, version: "0.6" }).success).toBe(false);
    expect(UpdateManifestSchema.safeParse({ ...m, platforms: { "win32-x64": { pack: { ...asset, name: "../x" }, index: asset } } }).success).toBe(false);
    expect(UpdateManifestSchema.safeParse({ ...m, platforms: { "win32-x64": { pack: { ...asset, sha256: "xyz" }, index: asset } } }).success).toBe(false);
  });

  it("an index path is relative and stays inside the app", () => {
    expect(safeEntryPath("resources/app.asar")).toBe(true);
    for (const bad of ["", "/etc/passwd", "../x", "a/../../x", "a//b", "a/./b", "C:\\x", "a\\b"]) expect(safeEntryPath(bad), bad).toBe(false);
  });
});
