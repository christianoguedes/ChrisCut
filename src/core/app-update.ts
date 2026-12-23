/**
 * Updating the app by itself (docs/PLAN-AUTO-UPDATE.md): the pure part, also
 * used by the interface (no Node).
 *
 * - versions ("0.6.0") and their order;
 * - the release notes (`release-notes/<version>.json`, `next.json` while a
 *   version is prepared): a few highlights in the four languages, the models
 *   the version brings and an "important" mark;
 * - `update.json`, published with each release: the version, its notes, the
 *   number of changes, the recent versions and, per platform, the pack and the
 *   index of the app's files (see src/server/app-update-pack.ts);
 * - what the person is shown: the kind of notice, the highlights in their
 *   language (only the latest version's), the versions skipped in between;
 * - the state the updater reports to the pages (`AppUpdateView`).
 */
import { z } from "zod";
import { REQUIREMENTS, type Requirement } from "./capabilities.js";

// ------------------------------------------------------------------ versions

const VERSION_RE = /^(\d+)\.(\d+)\.(\d+)$/;

export const isVersion = (v: unknown): v is string => typeof v === "string" && VERSION_RE.test(v);

/** -1, 0 or 1 like a sort comparator; a malformed version counts as 0.0.0. */
export function compareVersions(a: string, b: string): number {
  const pa = VERSION_RE.exec(a)?.slice(1).map(Number) ?? [0, 0, 0];
  const pb = VERSION_RE.exec(b)?.slice(1).map(Number) ?? [0, 0, 0];
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i] < pb[i] ? -1 : 1;
  return 0;
}

export const isNewer = (candidate: string, than: string): boolean => compareVersions(candidate, than) > 0;

// ------------------------------------------------------------------ release notes

/** A text in the app's four languages (the same keys as the interface's messages). */
export const LangTextSchema = z.object({
  en: z.string().trim().min(1).max(200),
  pt: z.string().trim().min(1).max(200),
  es: z.string().trim().min(1).max(200),
  zh: z.string().trim().min(1).max(200),
});
export type LangText = z.infer<typeof LangTextSchema>;

/** The optional models a version can bring (Requirement ids of kind "model" in capabilities.ts). */
export const UPDATE_RESOURCES = (Object.keys(REQUIREMENTS) as Requirement[]).filter((r) => REQUIREMENTS[r].kind === "model");
export type UpdateResourceId = Requirement;

/** Highlights shown at most: the notice shows the first `NOTICE_HIGHLIGHTS`, "What's new" all of them. */
export const MAX_HIGHLIGHTS = 6;
export const NOTICE_HIGHLIGHTS = 3;

export const ReleaseNotesSchema = z.object({
  /** A fix the person should not wait for: a stronger notice (still nothing restarts by itself). */
  important: z.boolean().default(false),
  /** What the person will notice, most important first. None: a version of fixes. */
  highlights: z.array(z.object({ title: LangTextSchema, text: LangTextSchema })).max(MAX_HIGHLIGHTS).default([]),
  /** Models this version brings or changes: "What's new" offers those not downloaded yet. */
  resources: z
    .array(z.string())
    .default([])
    .refine((list) => list.every((r) => (UPDATE_RESOURCES as string[]).includes(r)), { message: `resources must be among: ${UPDATE_RESOURCES.join(", ")}` }),
});
export type ReleaseNotes = z.output<typeof ReleaseNotesSchema>;

export const EMPTY_NOTES: ReleaseNotes = { important: false, highlights: [], resources: [] };

/** The kind of notice a version gets. */
export type NoticeKind = "important" | "features" | "fixes";

export function noticeKind(notes: ReleaseNotes): NoticeKind {
  if (notes.important) return "important";
  return notes.highlights.length ? "features" : "fixes";
}

export type NotesLang = keyof LangText;

/** The notes' language for an interface locale ("pt-BR" → "pt"); English for any other. */
export function notesLang(locale: string): NotesLang {
  const base = locale.toLowerCase().split(/[-_]/)[0];
  return base === "pt" || base === "es" || base === "zh" ? base : "en";
}

/** The highlights in the person's language (`max` first ones). */
export function highlightsIn(notes: ReleaseNotes, locale: string, max = MAX_HIGHLIGHTS): { title: string; text: string }[] {
  const l = notesLang(locale);
  return notes.highlights.slice(0, max).map((h) => ({ title: h.title[l], text: h.text[l] }));
}

// ------------------------------------------------------------------ update.json

/** "win32-x64", "darwin-arm64": `${process.platform}-${process.arch}`. */
export type UpdatePlatform = string;

const AssetSchema = z.object({ name: z.string().min(1).regex(/^[\w.-]+$/), size: z.number().int().nonnegative(), sha256: z.string().regex(/^[0-9a-f]{64}$/) });

export const UpdateManifestSchema = z.object({
  format: z.literal(1),
  version: z.string().refine(isVersion, "version must be X.Y.Z"),
  /** ISO date of the release. */
  date: z.string(),
  notes: ReleaseNotesSchema,
  /** Changes listed in the release (commit titles): "Fixes and improvements · N changes". */
  changes: z.number().int().nonnegative().default(0),
  /** Recent versions, newest first (to name the ones skipped). */
  history: z.array(z.string().refine(isVersion)).max(50).default([]),
  /** The release's page (the full notes). */
  url: z.string().url(),
  /** Folder the assets are downloaded from (ends with "/"). */
  download: z.string().url(),
  platforms: z.record(z.string(), z.object({ pack: AssetSchema, index: AssetSchema })),
  /**
   * Whole packages, for the copies the system's own installer owns ("linux-x64": Ubuntu's `.deb`):
   * the app downloads the file and hands it to that installer (apt), which asks for the password.
   */
  packages: z.record(z.string(), AssetSchema).default({}),
});
export type UpdateManifest = z.output<typeof UpdateManifestSchema>;

/** Versions between the installed one and the latest (both excluded), newest first: "Also includes 0.6.0". */
export function skippedVersions(history: string[], installed: string, latest: string): string[] {
  return [...new Set(history)].filter((v) => isNewer(v, installed) && isNewer(latest, v)).sort((a, b) => compareVersions(b, a));
}

// ------------------------------------------------------------------ the pack's index

/** One path of the app: a file (with its bytes in the pack), a symbolic link or an empty folder. */
export interface PackEntry {
  /** Relative path with "/" (never "..", never absolute). */
  path: string;
  /** File: size, SHA-256 of its content, executable bit, where its compressed bytes are in the pack. */
  size?: number;
  sha256?: string;
  exec?: boolean;
  offset?: number;
  csize?: number;
  /** Symbolic link: its target, as written. */
  link?: string;
  /** An empty folder. */
  dir?: boolean;
}

export interface PackIndex {
  format: 1;
  version: string;
  platform: UpdatePlatform;
  /** Bytes of the pack. */
  packSize: number;
  entries: PackEntry[];
}

/** A path the index may hold: relative, "/" separated, no "." or ".." parts. */
export function safeEntryPath(p: unknown): p is string {
  if (typeof p !== "string" || !p || p.length > 1000 || p.startsWith("/") || p.includes("\\") || p.includes("\0")) return false;
  return p.split("/").every((part) => part !== "" && part !== "." && part !== "..");
}

// ------------------------------------------------------------------ what the pages are told

export type UpdatePhase =
  /** Nothing new (or not checked yet). */
  | "idle"
  | "checking"
  /** A newer version, not downloaded (downloads are off, or it waits to start). */
  | "available"
  | "downloading"
  /** Downloaded and checked: installs when the app quits, or at once. */
  | "ready"
  /** The last check or download failed (it is tried again later). */
  | "error"
  /** A newer version this copy cannot install by itself: the download page. */
  | "manual";

/**
 * Why a newer version has to be installed by hand ("package": a Linux copy that cannot hand the
 * `.deb` to apt by itself: not installed from it, no `pkexec`, or a release with no package).
 */
export type ManualReason = "dmg" | "translocated" | "readonly" | "platform" | "package";

export interface UpdateResourceView {
  id: UpdateResourceId;
  /** Bytes when downloaded. */
  size: number;
  installed: boolean;
  downloading?: { received: number; total: number };
  /** Waits its turn (models are downloaded one at a time). */
  queued?: boolean;
  error?: string;
}

export interface AppUpdateView {
  /** This copy can update itself (desktop app, packaged; off in the browser and in development). */
  supported: boolean;
  current: string;
  phase: UpdatePhase;
  /** The newer version, when there is one. */
  latest?: {
    version: string;
    date: string;
    notes: ReleaseNotes;
    changes: number;
    /** Versions skipped between the installed one and this one. */
    skipped: string[];
    url: string;
  };
  progress?: { received: number; total: number; holding?: "battery" | "busy" };
  error?: string;
  manual?: ManualReason;
  /** Time of the last check (ms). */
  lastCheck?: number;
  /** The app was just updated and "What's new" was not shown yet. */
  whatsNew?: { version: string; notes: ReleaseNotes; skipped: string[] };
  /** The optional models, with their state ("What's new", Settings). */
  resources: UpdateResourceView[];
  /** The update installs when the app quits (setting `updateInstallOnQuit`). */
  installOnQuit: boolean;
  /**
   * The update is the system's package (Ubuntu's `.deb`): installing asks for the administrator
   * password, so it only happens on "Restart and update", never by itself when the app quits.
   */
  systemPackage?: boolean;
  /** "What's new" offers the version's models (setting `updateNotifyResources`). */
  notifyResources: boolean;
  /** Every optional model is downloaded by itself (setting `updateExtras`). */
  extras: boolean;
}

/** The updater's settings (src/server/settings.ts). */
export interface UpdateSettings {
  updateCheck: boolean;
  updateDownload: boolean;
  updateInstallOnQuit: boolean;
  updateOnBattery: boolean;
  updateNotifyResources: boolean;
  updateExtras: boolean;
}

export const UPDATE_SETTING_KEYS = ["updateCheck", "updateDownload", "updateInstallOnQuit", "updateOnBattery", "updateNotifyResources", "updateExtras"] as const satisfies readonly (keyof UpdateSettings)[];

/**
 * "What's new" after an update: shown once per version, only when its notes
 * have highlights, never on a fresh install (the first-run setup is not done).
 * `seen` is the last version it was shown for (or recorded silently).
 */
export function whatsNewDue(o: { seen?: string; current: string; onboarded: boolean; notes: ReleaseNotes | null }): "show" | "record" | "none" {
  if (o.seen && !isNewer(o.current, o.seen)) return "none";
  if (!o.seen && !o.onboarded) return "record";
  return o.notes?.highlights.length ? "show" : "record";
}

/** The version's models, in the notes' order, with their state ("What's new" lists them while it is open). */
export function versionResources(notes: ReleaseNotes, resources: UpdateResourceView[]): UpdateResourceView[] {
  return notes.resources.flatMap((id) => resources.filter((r) => r.id === id));
}

/** The version's models not downloaded yet: "What's new" offers them when there is any. */
export function newResources(notes: ReleaseNotes, resources: UpdateResourceView[]): UpdateResourceView[] {
  return versionResources(notes, resources).filter((r) => !r.installed);
}
