/**
 * Version of the project file format (`"version"` in a `.chris` file).
 *
 * Rules (see "Format version" in docs/PROJECT-FORMAT.md):
 * - Every change that widens what a `.chris` file can hold (a new field, a new
 *   enum value, a new asset type…) bumps DOC_VERSION. A compatible change, one
 *   that only adds, bumps the last number (0.0.1 → 0.0.2) and needs no
 *   translator: the newer app opens older files as they are.
 * - A breaking change (renaming or removing a field, changing its type or
 *   meaning) bumps the middle number (0.0.x → 0.1.0, later the first) and adds
 *   a translator to DOC_MIGRATIONS that turns the previous version into the
 *   new one. Avoid breaking changes: prefer adding.
 * - An app opens files from MIN_DOC_VERSION up to DOC_VERSION. A newer file is
 *   refused with ProjectTooNewError (the person must update the app: the
 *   releases page), never opened and saved back without the fields it does not
 *   know.
 * - `test/doc-version.test.ts` fails when the schema changes without a new
 *   entry in `schema/doc-versions.json`.
 *
 * Browser-safe: no Node imports.
 */
import { t } from "../i18n/index.js";

/** The version this app writes, and the newest it opens. */
export const DOC_VERSION = "0.0.2";
/** The oldest version this app opens (directly, or through DOC_MIGRATIONS). */
export const MIN_DOC_VERSION = "0.0.1";
/** Where a person gets a newer app. */
export const APP_RELEASES_URL = "https://github.com/christianoguedes/ChrisCut/releases";

/** A file with no version, or the `1` of files made before versioning, counts as this one. */
const LEGACY_VERSION = "0.0.1";
export const DOC_VERSION_PATTERN = /^\d+\.\d+\.\d+$/;

/**
 * Translators for breaking changes, in order: each turns a file of version
 * `from` into one of version `to`. Empty while every change has only added.
 */
export const DOC_MIGRATIONS: { from: string; to: string; migrate: (doc: Record<string, unknown>) => Record<string, unknown> }[] = [];

/** Compares two "X.Y.Z" versions: negative if a < b, 0 if equal, positive if a > b. */
export function compareDocVersions(a: string, b: string): number {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
  return 0;
}

export class ProjectTooNewError extends Error {
  readonly code = "project_too_new";
  readonly releasesUrl = APP_RELEASES_URL;
  constructor(public readonly docVersion: string) {
    super(t("docVersion.tooNew", { doc: docVersion, app: DOC_VERSION, url: APP_RELEASES_URL }));
    this.name = "ProjectTooNewError";
  }
}

export class ProjectTooOldError extends Error {
  readonly code = "project_too_old";
  constructor(public readonly docVersion: string) {
    super(t("docVersion.tooOld", { doc: docVersion, min: MIN_DOC_VERSION }));
    this.name = "ProjectTooOldError";
  }
}

/** The format version a parsed JSON file declares ("0.0.1" when it declares none, or the legacy 1). */
export function docVersionOf(data: unknown): string {
  const v = data && typeof data === "object" ? (data as { version?: unknown }).version : undefined;
  if (v === undefined || v === 1) return LEGACY_VERSION;
  return typeof v === "string" && DOC_VERSION_PATTERN.test(v) ? v : String(v);
}

/**
 * Checks the version of a raw project file before validating it, and runs the
 * translators an older file needs. Throws ProjectTooNewError for a file newer
 * than this app (whatever else it holds) and ProjectTooOldError for one older
 * than it can translate. Leaves a malformed version to the schema.
 */
export function upgradeDoc(data: unknown): unknown {
  let version = docVersionOf(data);
  if (!DOC_VERSION_PATTERN.test(version)) return data;
  if (compareDocVersions(version, DOC_VERSION) > 0) throw new ProjectTooNewError(version);
  if (compareDocVersions(version, MIN_DOC_VERSION) < 0) throw new ProjectTooOldError(version);
  let doc = data as Record<string, unknown>;
  for (const m of DOC_MIGRATIONS) {
    if (compareDocVersions(version, m.from) !== 0) continue;
    doc = { ...m.migrate(doc), version: m.to };
    version = m.to;
  }
  return doc;
}

/** True for the errors that mean "this app cannot open this file's format version". */
export function isDocVersionError(e: unknown): e is ProjectTooNewError | ProjectTooOldError {
  return e instanceof ProjectTooNewError || e instanceof ProjectTooOldError;
}

/**
 * What the format version fingerprints: the project's JSON Schema without
 * prose (`description`) and without the `version` field itself (its default
 * is DOC_VERSION, which would change the fingerprint of every bump). Hash it
 * with SHA-256 (test/doc-version.test.ts, scripts/check-doc-version.ts).
 */
export function schemaFingerprintInput(schema: unknown): string {
  const strip = (v: unknown): unknown =>
    Array.isArray(v) ? v.map(strip) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).filter(([k]) => k !== "description").map(([k, x]) => [k, strip(x)])) : v;
  const s = strip(schema) as { properties?: Record<string, unknown> };
  if (s.properties) {
    const { version: _version, ...rest } = s.properties;
    s.properties = rest;
  }
  return JSON.stringify(s);
}
