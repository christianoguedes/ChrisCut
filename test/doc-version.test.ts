import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeSample } from "../examples/make-sample.js";
import { loadProject, saveProject } from "../src/core/project-io.js";
import { compareDocVersions, DOC_VERSION, MIN_DOC_VERSION, ProjectTooNewError, APP_RELEASES_URL, schemaFingerprintInput } from "../src/schema/doc-version.js";
import { parseProject, ProjectValidationError, projectJsonSchema } from "../src/schema/project.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import { freshDir } from "./helpers.js";

/** The schema's shape, without its prose: describing a field better does not change the format. */
function fingerprint(): string {
  return createHash("sha256").update(schemaFingerprintInput(projectJsonSchema())).digest("hex");
}

describe("project format version", () => {
  it("every schema change has its own version (schema/doc-versions.json)", async () => {
    const history = JSON.parse(await readFile(path.resolve("schema/doc-versions.json"), "utf8")) as Record<string, string>;
    const versions = Object.keys(history);
    // In order, the last one being this app's.
    expect([...versions].sort(compareDocVersions)).toEqual(versions);
    expect(versions.at(-1)).toBe(DOC_VERSION);
    expect(compareDocVersions(MIN_DOC_VERSION, DOC_VERSION)).toBeLessThanOrEqual(0);
    const now = fingerprint();
    if (history[DOC_VERSION] !== now) {
      throw new Error(
        `The project schema changed: bump DOC_VERSION in src/schema/doc-version.ts (0.0.x+1 when it only adds; ` +
          `a breaking change also needs a translator in DOC_MIGRATIONS) and add "<version>": "${now}" to schema/doc-versions.json. ` +
          `Then document it under "Format version" in docs/PROJECT-FORMAT.md.`,
      );
    }
  });

  it("files without a version, or with the legacy 1, open as 0.0.1 and are written in this app's version", () => {
    expect(parseProject({}).version).toBe(DOC_VERSION);
    expect(parseProject({ version: 1 }).version).toBe(DOC_VERSION);
    expect(parseProject({ version: "0.0.1" }).version).toBe(DOC_VERSION);
  });

  it("a newer file is refused with a message pointing to the releases page, whatever it holds", () => {
    // Fields and values this version does not know must not turn into validation errors.
    const newer = { version: "999.0.0", clips: [{ id: "c", kind: "hologram" }], newThing: { a: 1 } };
    expect(() => parseProject(newer)).toThrow(ProjectTooNewError);
    try {
      parseProject(newer);
    } catch (e) {
      expect((e as Error).message).toContain("999.0.0");
      expect((e as Error).message).toContain(APP_RELEASES_URL);
      expect((e as ProjectTooNewError).code).toBe("project_too_new");
    }
    const [a, b, c] = DOC_VERSION.split(".").map(Number);
    expect(() => parseProject({ version: `${a}.${b}.${c + 1}` })).toThrow(ProjectTooNewError);
  });

  it("a malformed version is a validation error", () => {
    expect(() => parseProject({ version: "latest" })).toThrow(ProjectValidationError);
    expect(() => parseProject({ version: 2 })).toThrow(ProjectValidationError);
  });

  describe("on disk and in the editor", () => {
    let dir: string;
    let file: string;
    let srv: RunningServer;
    beforeAll(async () => {
      dir = await freshDir("doc-version");
      file = await makeSample(dir, { long: false });
      srv = await startServer({ projectFile: file, port: 0, log: false });
    });
    afterAll(async () => srv?.close());

    it("saving writes this app's version", async () => {
      const lp = await loadProject(file);
      await saveProject(lp.file, lp.project);
      expect(JSON.parse(await readFile(file, "utf8")).version).toBe(DOC_VERSION);
    });

    it("a file from before shadowColor/autoZoom opens and saves unchanged; one with them keeps them", async () => {
      const older = path.join(dir, "older.chris");
      const data = JSON.parse(await readFile(file, "utf8")) as { version: string; clips: Record<string, unknown>[]; subtitles: { style: Record<string, unknown> } };
      data.version = "0.0.1";
      await writeFile(older, JSON.stringify(data), "utf8");
      const lp = await loadProject(older);
      expect("shadowColor" in lp.project.subtitles.style).toBe(false);
      expect(lp.project.clips.some((c) => "autoZoom" in c)).toBe(false);
      await saveProject(lp.file, lp.project);
      const saved = JSON.parse(await readFile(older, "utf8")) as typeof data;
      expect(saved.version).toBe(DOC_VERSION);
      expect("shadowColor" in saved.subtitles.style).toBe(false);
      expect(saved.clips.some((c) => "autoZoom" in c)).toBe(false);

      const withFields = path.join(dir, "with-fields.chris");
      saved.subtitles.style.shadowColor = "#FF0044";
      saved.clips[0].autoZoom = 1.08;
      await writeFile(withFields, JSON.stringify(saved), "utf8");
      const lp2 = await loadProject(withFields);
      await saveProject(lp2.file, lp2.project);
      const back = JSON.parse(await readFile(withFields, "utf8")) as typeof data;
      expect(back.subtitles.style.shadowColor).toBe("#FF0044");
      expect(back.clips[0].autoZoom).toBe(1.08);
      expect((await loadProject(withFields)).project).toEqual(lp2.project);
    });

    it("opening a newer file answers project_too_new with the releases page, and nothing changes", async () => {
      const newer = path.join(dir, "newer.chris");
      const raw = JSON.stringify({ ...JSON.parse(await readFile(file, "utf8")), version: "999.0.0" });
      await writeFile(newer, raw, "utf8");
      const r = await fetch(srv.url + "/api/project/open", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ file: newer }) });
      expect(r.status).toBe(422);
      const body = (await r.json()) as { code: string; releasesUrl: string; docVersion: string };
      expect(body).toMatchObject({ code: "project_too_new", releasesUrl: APP_RELEASES_URL, docVersion: "999.0.0" });
      expect(await readFile(newer, "utf8")).toBe(raw);
      await expect(startServer({ projectFile: newer, port: 0, log: false })).rejects.toThrow(ProjectTooNewError);
    });
  });
});
