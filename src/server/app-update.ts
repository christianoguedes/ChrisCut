/**
 * The app updating itself (docs/PLAN-AUTO-UPDATE.md): `AppUpdater` checks the
 * latest release's `update.json`, downloads only the files that changed
 * (src/server/app-update-pack.ts), prepares the new app next to the installed
 * one, and installs it when the app quits (or at once, when the person asks),
 * through a small helper that swaps the two folders. A copy that the system's
 * package manager owns (Ubuntu's `.deb`: `systemPackage`) downloads the whole
 * package instead and hands it to apt on "Restart and update", which asks for
 * the password. It also says when to show
 * "What's new", and downloads the optional models when the person wants all of
 * them ("Always download extra resources").
 *
 * Made by the desktop app's main process (src/electron/main.ts), only when it
 * runs packaged (or with CHRISCUT_UPDATE_FEED); the editor's server gets it for
 * its routes and its `app-update` event (`registerAppUpdateRoutes`).
 */
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import type { Express, NextFunction, Request as HttpRequest, Response as HttpResponse } from "express";
import {
  ReleaseNotesSchema,
  UPDATE_RESOURCES,
  UpdateManifestSchema,
  isNewer,
  skippedVersions,
  whatsNewDue,
  type AppUpdateView,
  type ManualReason,
  type PackIndex,
  type ReleaseNotes,
  type UpdateManifest,
  type UpdatePhase,
  type UpdateResourceId,
  type UpdateResourceView,
} from "../core/app-update.js";
import { t } from "../i18n/index.js";
import {
  HELPER_PKG_SH,
  HELPER_PS1,
  HELPER_SH,
  downloadBlobs,
  downloadPackage,
  parseIndex,
  planUpdate,
  stageUpdate,
  verifyTree,
  type HelperResult,
  type UpdateFetch,
  type UpdatePlan,
} from "./app-update-pack.js";
import { netFetch } from "./net.js";
import { rawFsp } from "./raw-fs.js";
import type { UserSettings } from "./settings.js";

/** The latest release's manifest (drafts and prereleases are never "latest"). */
export const UPDATE_FEED = "https://github.com/christianoguedes/ChrisCut/releases/latest/download/update.json";

/** An optional model, as the model classes already are (status, download, changes). */
export interface UpdateResource {
  status(): { installed: boolean; size: number; downloading?: { received: number; total: number }; error?: string };
  download(): Promise<void>;
  onChange(fn: () => void): () => void;
}

export interface AppUpdaterOptions {
  /** The running version. */
  current: string;
  /** `${process.platform}-${process.arch}`: the pack to use. */
  platform: string;
  /** The installed app: the `.app` on macOS, the install folder on Windows. */
  appRoot: string;
  /** This copy cannot install a new version by itself: the notice offers the download page. */
  manual?: ManualReason;
  /**
   * This copy belongs to a package of the system (Ubuntu's `.deb`, `ownedByPackage`): the update is
   * the release's whole package (`packages` of update.json), installed by apt through `pkexec` when
   * the person asks to restart and update. Never by itself at quit: it asks for the password.
   */
  systemPackage?: boolean;
  settings: UserSettings;
  /** Where the updater keeps its state and the downloaded pieces (`<settings folder>/update`). */
  dir: string;
  /** The release notes the app ships (`release-notes/`): "What's new" of the running version. */
  notesDir: string;
  feedUrl?: string;
  fetch?: UpdateFetch;
  /** Running on battery (the download waits unless `updateOnBattery`). */
  onBattery?: () => boolean;
  /** A render or an export is running: the download waits. */
  busy?: () => boolean;
  /** The optional models ("What's new", "Always download extra resources"). */
  resources?: Partial<Record<UpdateResourceId, UpdateResource>>;
  /** Paths of the installed folder that are not the app and stay (the Windows uninstaller). */
  keep?: (rel: string) => boolean;
  /** Checks a staged app before it is offered (macOS: its signature). */
  verifyStaged?: (dir: string) => Promise<void>;
  /** Asks the app to quit ("Restart and update"): the install runs at quit. */
  quit?: () => void;
  /** Opened after the swap when the person asked to restart (the `.app`, or the `.exe`). */
  relaunch?: string;
  /** Starts the helper (tests replace it; default: a detached process). */
  runHelper?: (command: string, args: string[], cwd: string) => void;
  /** The process the helper waits for (default: this one). */
  pid?: number;
  /** First check after start (ms, default 15 s), then every `intervalMs` (default 6 h). */
  checkDelayMs?: number;
  intervalMs?: number;
  /** A failed download is tried again after this (ms, default 10 min). */
  retryMs?: number;
  /** How often a held download looks again (ms, default 30 s). */
  holdPollMs?: number;
}

interface Persisted {
  /** The version being downloaded or ready, with its manifest. */
  target?: { manifest: UpdateManifest; ready?: boolean };
  /** The helper was started: read at the next start. */
  installing?: { version: string; from: string; skipped: string[] };
  lastCheck?: number;
  /** The models the person asked for that are not here yet: resumed at the next start. */
  resources?: UpdateResourceId[];
}

const HELPER_RESULTS = new Set<HelperResult>(["ok", "timeout", "move-old", "move-new", "cancelled", "package"]);

/** Reads the release notes of a version from the app's `release-notes/` (its own file, else `next.json`). */
export function readShippedNotes(notesDir: string, version: string): ReleaseNotes | null {
  for (const f of [`${version}.json`, "next.json"]) {
    try {
      return ReleaseNotesSchema.parse(JSON.parse(readFileSync(path.join(notesDir, f), "utf8")));
    } catch {
      /* the next one */
    }
  }
  return null;
}

/** `.ChrisCut-update.app` / `.ChrisCut-old` next to the installed app. */
export function sidePaths(appRoot: string): { staged: string; old: string } {
  const ext = path.extname(appRoot);
  const name = path.basename(appRoot, ext);
  const dir = path.dirname(appRoot);
  return { staged: path.join(dir, `.${name}-update${ext}`), old: path.join(dir, `.${name}-old${ext}`) };
}

export class AppUpdater {
  private phase: UpdatePhase = "idle";
  private state: Persisted = {};
  private error: string | undefined;
  private progress: { received: number; total: number; holding?: "battery" | "busy" } | undefined;
  private whatsNew: AppUpdateView["whatsNew"];
  private listeners = new Set<(v: AppUpdateView) => void>();
  /** The scheduled checks (`schedule`), and the other timers (retries, the first look for extras). */
  private checkTimers: NodeJS.Timeout[] = [];
  private timers: NodeJS.Timeout[] = [];
  private checking: Promise<void> | null = null;
  private downloading: Promise<void> | null = null;
  private abort: AbortController | null = null;
  private installRequested = false;
  private wake: (() => void) | null = null;
  private stopped = false;
  private extrasJob: Promise<void> | null = null;
  private extrasFailed = new Set<string>();
  private resourceQueue: UpdateResourceId[] = [];
  private lastEmit = 0;
  private emitTimer: NodeJS.Timeout | null = null;
  private readonly fetchFn: UpdateFetch;
  private readonly side: { staged: string; old: string };

  constructor(private readonly o: AppUpdaterOptions) {
    this.fetchFn = o.fetch ?? ((url, init) => netFetch(url, init));
    this.side = sidePaths(o.appRoot);
    for (const id of UPDATE_RESOURCES) {
      const r = o.resources?.[id];
      r?.onChange(() => {
        // Here now, whoever downloaded it (Settings too): nothing left to resume.
        if (this.state.resources?.includes(id) && r.status().installed) this.settled(id);
        this.changed(true);
      });
    }
  }

  private get settings() {
    return this.o.settings.value;
  }

  // ---------------------------------------------------------------- state

  private get stateFile() {
    return path.join(this.o.dir, "state.json");
  }
  private get resultFile() {
    return path.join(this.o.dir, "result.txt");
  }
  private blobsDir(version: string) {
    return path.join(this.o.dir, version, "pieces");
  }

  /** Synchronous: it also runs while the app quits. */
  private save(): void {
    try {
      mkdirSync(this.o.dir, { recursive: true });
      const tmp = `${this.stateFile}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify(this.state, null, 2));
      renameSync(tmp, this.stateFile);
    } catch (e) {
      console.error("update state:", e);
    }
  }

  private load(): void {
    try {
      const raw = JSON.parse(readFileSync(this.stateFile, "utf8")) as Persisted;
      const m = raw.target ? UpdateManifestSchema.safeParse(raw.target.manifest) : null;
      this.state = {
        target: m?.success ? { manifest: m.data, ready: !!raw.target?.ready } : undefined,
        installing: raw.installing,
        lastCheck: typeof raw.lastCheck === "number" ? raw.lastCheck : undefined,
        resources: Array.isArray(raw.resources) ? raw.resources.filter((id) => UPDATE_RESOURCES.includes(id)) : undefined,
      };
    } catch {
      this.state = {};
    }
  }

  // ---------------------------------------------------------------- what the pages see

  view(): AppUpdateView {
    const m = this.state.target?.manifest;
    const latest =
      m && isNewer(m.version, this.o.current)
        ? { version: m.version, date: m.date, notes: m.notes, changes: m.changes, skipped: skippedVersions(m.history, this.o.current, m.version), url: m.url }
        : undefined;
    return {
      supported: true,
      current: this.o.current,
      phase: latest ? this.phase : this.phase === "checking" || this.phase === "error" ? this.phase : "idle",
      ...(latest ? { latest } : {}),
      ...(this.progress && this.phase === "downloading" ? { progress: { ...this.progress } } : {}),
      ...(this.error ? { error: this.error } : {}),
      ...(this.phase === "manual" ? { manual: this.manualReason() } : {}),
      ...(this.state.lastCheck ? { lastCheck: this.state.lastCheck } : {}),
      ...(this.whatsNew ? { whatsNew: this.whatsNew } : {}),
      resources: this.resourceViews(),
      installOnQuit: this.settings.updateInstallOnQuit && !this.o.systemPackage,
      ...(this.o.systemPackage ? { systemPackage: true } : {}),
      notifyResources: this.settings.updateNotifyResources,
      extras: this.settings.updateExtras,
    };
  }

  resourceViews(): UpdateResourceView[] {
    const out: UpdateResourceView[] = [];
    for (const id of UPDATE_RESOURCES) {
      const r = this.o.resources?.[id];
      if (!r) continue;
      const s = r.status();
      out.push({
        id,
        size: s.size,
        installed: s.installed,
        ...(s.downloading ? { downloading: { received: s.downloading.received, total: s.downloading.total } } : {}),
        ...(s.error ? { error: s.error } : {}),
        ...(!s.installed && !s.downloading && this.resourceQueue.includes(id) ? { queued: true } : {}),
      });
    }
    return out;
  }

  on(fn: (v: AppUpdateView) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** Tells the pages; progress at most a few times a second. */
  private changed(progress = false): void {
    if (this.stopped) return;
    const now = Date.now();
    if (progress && now - this.lastEmit < 250) {
      this.emitTimer ??= setTimeout(() => {
        this.emitTimer = null;
        this.changed();
      }, 250);
      return;
    }
    this.lastEmit = now;
    const v = this.view();
    for (const l of this.listeners) l(v);
  }

  private manualReason(): ManualReason {
    const m = this.state.target?.manifest;
    if (this.o.manual) return this.o.manual;
    if (m && !this.offered(m)) return this.o.systemPackage ? "package" : "platform";
    return "readonly";
  }

  /** The release has what this copy installs: its platform's pack, or its package. */
  private offered(m: UpdateManifest): boolean {
    return this.o.systemPackage ? !!m.packages[this.o.platform] : !!m.platforms[this.o.platform];
  }

  /** The downloaded package of a version (`systemPackage`). */
  private packageFile(m: UpdateManifest): string {
    return path.join(this.o.dir, m.version, m.packages[this.o.platform]?.name ?? "package");
  }

  /** What "ready" stands on is still there: the staged app, or the downloaded package. */
  private prepared(m: UpdateManifest): boolean {
    return existsSync(this.o.systemPackage ? this.packageFile(m) : this.side.staged);
  }

  // ---------------------------------------------------------------- start and stop

  /** Reads the state, the last install's result, "What's new"; schedules the checks. */
  async start(): Promise<void> {
    this.load();
    await this.afterRestart();
    this.prepareWhatsNew();
    const target = this.state.target;
    if (target && !isNewer(target.manifest.version, this.o.current)) {
      await this.drop(target.manifest.version);
    } else if (target?.ready) {
      if (this.prepared(target.manifest)) this.phase = this.o.manual ? "manual" : "ready";
      else this.state.target = { manifest: target.manifest };
    }
    if (this.state.target && !this.state.target.ready) this.phase = this.o.manual || !this.offered(this.state.target.manifest) ? "manual" : "available";
    this.save();
    this.schedule();
    this.o.settings.on((s) => {
      this.schedule();
      if (s.updateDownload && this.phase === "available") void this.download();
      if (s.updateExtras) void this.extras();
      this.changed();
    });
    const first = setTimeout(() => void this.extras(), this.o.checkDelayMs ?? 15_000);
    first.unref?.();
    this.timers.push(first);
    this.changed();
    // The models asked for that the app closed on: they go on from where they stopped.
    const asked = this.state.resources?.filter((id) => !this.o.resources?.[id]?.status().installed) ?? [];
    if (asked.length) this.downloadResources(asked);
  }

  private scheduled = false;
  private schedule(): void {
    const on = this.settings.updateCheck;
    if (on === this.scheduled) return;
    this.scheduled = on;
    for (const tm of this.checkTimers.splice(0)) clearTimeout(tm);
    if (!on) return;
    const first = setTimeout(() => void this.check(), this.o.checkDelayMs ?? 15_000);
    const every = setInterval(() => void this.check(), this.o.intervalMs ?? 6 * 3600_000);
    first.unref?.();
    every.unref?.();
    this.checkTimers.push(first, every);
  }

  /** The computer woke up: a check (when checks are on). */
  resumed(): void {
    if (this.settings.updateCheck) void this.check();
  }

  /** The power source or a render changed: a held download looks again. */
  poke(): void {
    this.wake?.();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    for (const tm of [...this.checkTimers.splice(0), ...this.timers.splice(0)]) clearTimeout(tm);
    if (this.emitTimer) clearTimeout(this.emitTimer);
    this.abort?.abort();
    this.wake?.();
    await Promise.allSettled([this.downloading, this.checking]);
  }

  /** The helper's result after a restart: the new version runs, or the old one is still here. */
  private async afterRestart(): Promise<void> {
    const inst = this.state.installing;
    if (!inst) return;
    let result: string | null = null;
    try {
      result = readFileSync(this.resultFile, "utf8").trim();
    } catch {
      /* the helper wrote nothing */
    }
    rmSync(this.resultFile, { force: true });
    this.state.installing = undefined;
    if (this.o.current === inst.version) {
      // Updated: the pieces and the old app go.
      await fs.rm(path.join(this.o.dir, inst.version), { recursive: true, force: true }).catch(() => {});
      await rawFsp.rm(this.side.old, { recursive: true, force: true }).catch(() => {});
      this.updatedFrom = { version: inst.version, skipped: inst.skipped };
      this.state.target = undefined;
    } else {
      const why = result && HELPER_RESULTS.has(result as HelperResult) ? result : "no-result";
      // The password window was closed: nothing failed, the update is still ready.
      this.error = why === "cancelled" ? t("appUpdate.errInstallCancelled") : this.o.systemPackage ? t("appUpdate.errInstallPackage", { reason: why }) : t("appUpdate.errInstall", { reason: why });
    }
  }

  private updatedFrom: { version: string; skipped: string[] } | undefined;

  /** "What's new" of the running version: shown once, never on a fresh install. */
  private prepareWhatsNew(): void {
    const notes = readShippedNotes(this.o.notesDir, this.o.current);
    const due = whatsNewDue({ seen: this.settings.updateSeenVersion, current: this.o.current, onboarded: this.settings.onboarded, notes });
    if (due === "show" && notes) this.whatsNew = { version: this.o.current, notes, skipped: this.updatedFrom?.skipped ?? [] };
    else if (due === "record") void this.o.settings.update({ updateSeenVersion: this.o.current }).catch(() => {});
  }

  /** "What's new" was seen (closed): never again for this version. */
  async markSeen(): Promise<void> {
    this.whatsNew = undefined;
    await this.o.settings.update({ updateSeenVersion: this.o.current });
    this.changed();
  }

  /** Stops and removes what was prepared for a version that is no longer wanted. */
  private async drop(version: string): Promise<void> {
    this.state.target = undefined;
    this.phase = "idle";
    this.progress = undefined;
    this.abort?.abort();
    this.wake?.();
    await this.downloading?.catch(() => {});
    if (!this.o.systemPackage) await rawFsp.rm(this.side.staged, { recursive: true, force: true }).catch(() => {});
    await fs.rm(path.join(this.o.dir, version), { recursive: true, force: true }).catch(() => {});
  }

  // ---------------------------------------------------------------- check

  /** Looks for a newer version; with `download` setting on, starts the download. Never throws. */
  check(): Promise<void> {
    this.checking ??= this.runCheck().finally(() => {
      this.checking = null;
    });
    return this.checking;
  }

  private async runCheck(): Promise<void> {
    const before = this.phase;
    const busyPhase = before === "downloading" || before === "ready";
    if (!busyPhase) {
      this.phase = "checking";
      this.changed();
    }
    try {
      const res = await this.fetchFn(`${this.o.feedUrl ?? UPDATE_FEED}?t=${Date.now()}`, { headers: { accept: "application/json" } });
      if (res.status === 404) {
        // No release has an update.json yet.
        this.state.lastCheck = Date.now();
        this.error = undefined;
        if (!busyPhase) this.phase = this.state.target ? before : "idle";
        return;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const parsed = UpdateManifestSchema.safeParse(await res.json());
      if (!parsed.success) throw new Error(t("appUpdate.errFeed"));
      const m = parsed.data;
      this.state.lastCheck = Date.now();
      this.error = undefined;
      const cur = this.state.target?.manifest;
      if (!isNewer(m.version, this.o.current)) {
        if (cur) await this.drop(cur.version);
        this.phase = "idle";
        return;
      }
      // A newer one than the one being prepared: start over.
      if (cur && cur.version !== m.version) await this.drop(cur.version);
      if (cur?.version === m.version && this.state.target?.ready) {
        this.state.target = { manifest: m, ready: true };
        this.phase = this.o.manual ? "manual" : "ready";
        return;
      }
      this.state.target = { manifest: m };
      if (this.o.manual || !this.offered(m)) {
        this.phase = "manual";
        return;
      }
      if (this.phase !== "downloading") this.phase = "available";
      if (this.settings.updateDownload) void this.download();
    } catch (e) {
      this.error = t("appUpdate.errCheck", { message: (e as Error).message });
      if (this.phase === "checking") this.phase = this.state.target ? before : "error";
    } finally {
      this.save();
      this.changed();
      if (this.settings.updateExtras) void this.extras();
    }
  }

  // ---------------------------------------------------------------- download and staging

  private holdReason(): "battery" | "busy" | undefined {
    if (!this.settings.updateOnBattery && this.o.onBattery?.()) return "battery";
    if (this.o.busy?.()) return "busy";
    return undefined;
  }

  /** Waits while held (battery, a render), or until poked; `alive` false ends the wait. */
  private async waitHolds(alive: () => boolean): Promise<void> {
    for (let h = this.holdReason(); h && alive(); h = this.holdReason()) {
      if (this.progress) this.progress.holding = h;
      else this.progress = { received: 0, total: 0, holding: h };
      this.changed();
      await new Promise<void>((resolve) => {
        const tm = setTimeout(resolve, this.o.holdPollMs ?? 30_000);
        this.wake = () => {
          clearTimeout(tm);
          resolve();
        };
      });
      this.wake = null;
    }
    if (this.progress) delete this.progress.holding;
  }

  /** Downloads and prepares the newer version (once at a time). */
  download(): Promise<void> {
    this.downloading ??= this.runDownload().finally(() => {
      this.downloading = null;
    });
    return this.downloading;
  }

  private runDownload(): Promise<void> {
    return this.o.systemPackage ? this.runPackageDownload() : this.runPackDownload();
  }

  /** The whole package (Ubuntu's `.deb`), kept in the updater's folder until apt installs it. */
  private async runPackageDownload(): Promise<void> {
    const target = this.state.target;
    const m = target?.manifest;
    const asset = m?.packages[this.o.platform];
    if (!m || !asset || target.ready || this.o.manual) return;
    this.phase = "downloading";
    this.error = undefined;
    this.progress = { received: 0, total: asset.size };
    this.changed();
    const alive = () => !this.stopped && this.state.target?.manifest.version === m.version;
    try {
      for (;;) {
        await this.waitHolds(alive);
        if (!alive()) return;
        this.abort = new AbortController();
        const ac = this.abort;
        try {
          await downloadPackage({
            url: m.download + asset.name,
            file: this.packageFile(m),
            size: asset.size,
            sha256: asset.sha256,
            fetch: this.fetchFn,
            signal: ac.signal,
            onProgress: (received, total) => {
              this.progress = { received, total };
              if (this.holdReason()) ac.abort();
              this.changed(true);
            },
          });
          break;
        } catch (e) {
          // Held (battery, a render): wait and resume where it was. Stopped or replaced: the outer catch says nothing.
          if (!ac.signal.aborted || !alive()) throw e;
        } finally {
          this.abort = null;
        }
      }
      if (!alive()) return;
      this.state.target = { manifest: m, ready: true };
      this.phase = "ready";
      this.progress = undefined;
    } catch (e) {
      if (!alive()) return;
      this.failedDownload(e);
    } finally {
      this.save();
      this.changed();
    }
  }

  /** Says why, and tries again later (when downloads are on). */
  private failedDownload(e: unknown): void {
    this.error = t("appUpdate.errDownload", { message: (e as Error).message });
    this.phase = "available";
    this.progress = undefined;
    const retry = setTimeout(() => {
      if (this.settings.updateDownload && this.phase === "available") void this.download();
    }, this.o.retryMs ?? 10 * 60_000);
    retry.unref?.();
    this.timers.push(retry);
  }

  private async runPackDownload(): Promise<void> {
    const target = this.state.target;
    const m = target?.manifest;
    const assets = m?.platforms[this.o.platform];
    if (!m || !assets || target.ready || this.o.manual) return;
    this.phase = "downloading";
    this.error = undefined;
    this.progress = { received: 0, total: assets.pack.size };
    this.changed();
    const vdir = path.join(this.o.dir, m.version);
    const alive = () => !this.stopped && this.state.target?.manifest.version === m.version;
    try {
      await this.waitHolds(alive);
      if (!alive()) return;
      const index = await this.index(m, vdir);
      let plan: UpdatePlan | null = null;
      for (;;) {
        await this.waitHolds(alive);
        if (!alive()) return;
        plan ??= await planUpdate(this.o.appRoot, index, this.o.keep);
        this.progress = { received: 0, total: plan.bytes };
        this.abort = new AbortController();
        const ac = this.abort;
        try {
          await downloadBlobs({
            url: m.download + assets.pack.name,
            packSize: index.packSize,
            blobs: plan.blobs,
            dir: this.blobsDir(m.version),
            fetch: this.fetchFn,
            signal: ac.signal,
            onProgress: (received, total) => {
              this.progress = { received, total };
              if (this.holdReason()) ac.abort();
              this.changed(true);
            },
          });
          break;
        } catch (e) {
          // Held (battery, a render): wait and resume where it was. Stopped or replaced: the outer catch says nothing.
          if (!ac.signal.aborted || !alive()) throw e;
        } finally {
          this.abort = null;
        }
      }
      await this.waitHolds(alive);
      if (!alive()) return;
      await stageUpdate({ root: this.o.appRoot, staged: this.side.staged, index, plan, blobs: this.blobsDir(m.version), keep: this.o.keep });
      if (process.platform === "darwin") await clearQuarantine(this.side.staged);
      await verifyTree(this.side.staged, index, this.o.keep);
      await this.o.verifyStaged?.(this.side.staged);
      await fs.rm(this.blobsDir(m.version), { recursive: true, force: true });
      if (!alive()) return;
      this.state.target = { manifest: m, ready: true };
      this.phase = "ready";
      this.progress = undefined;
    } catch (e) {
      if (!alive()) return;
      this.failedDownload(e);
    } finally {
      this.save();
      this.changed();
    }
  }

  /** The version's index: downloaded once (checked against the manifest), kept with its pieces. */
  private async index(m: UpdateManifest, vdir: string): Promise<PackIndex> {
    const a = m.platforms[this.o.platform].index;
    const file = path.join(vdir, a.name);
    let gz: Buffer | null = await fs.readFile(file).catch(() => null);
    const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
    if (!gz || gz.length !== a.size || sha(gz) !== a.sha256) {
      const res = await this.fetchFn(m.download + a.name);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      gz = Buffer.from(await res.arrayBuffer());
      if (gz.length !== a.size || sha(gz) !== a.sha256) throw new Error(t("appUpdate.errFeed"));
      await fs.mkdir(vdir, { recursive: true });
      await fs.writeFile(file, gz);
    }
    return parseIndex(gz, { version: m.version, platform: this.o.platform });
  }

  // ---------------------------------------------------------------- install

  /** "Restart and update": the app quits, the helper swaps the apps and opens the new one. */
  restartAndInstall(): boolean {
    if (this.phase !== "ready") return false;
    this.installRequested = true;
    if (this.o.quit) this.o.quit();
    else this.installAtQuit();
    return true;
  }

  /**
   * Called when the app quits: starts the helper when an update is ready and
   * either the person asked for it or "Install when the app quits" is on.
   * Synchronous (the app is going away). True when the helper was started.
   */
  installAtQuit(): boolean {
    if (this.phase !== "ready" || !this.state.target?.ready || this.o.manual) return false;
    // A package asks for the password: only when the person asked for the update now.
    if (!this.installRequested && (this.o.systemPackage || !this.settings.updateInstallOnQuit)) return false;
    const m = this.state.target.manifest;
    if (!this.prepared(m)) return false;
    try {
      mkdirSync(this.o.dir, { recursive: true });
      rmSync(this.resultFile, { force: true });
      const run = this.installRequested ? (this.o.relaunch ?? "") : "";
      const pid = String(this.o.pid ?? process.pid);
      let command: string;
      let args: string[];
      if (this.o.systemPackage) {
        const script = path.join(this.o.dir, "install-package.sh");
        writeFileSync(script, HELPER_PKG_SH, { encoding: "utf8", mode: 0o755 });
        command = "/bin/sh";
        args = [script, pid, this.packageFile(m), this.resultFile, run];
      } else if (process.platform === "win32") {
        const script = path.join(this.o.dir, "install-update.ps1");
        writeFileSync(script, "\ufeff" + HELPER_PS1, "utf8");
        command = "powershell.exe";
        args = ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden", "-File", script, "-ProcId", pid, "-App", this.o.appRoot, "-New", this.side.staged, "-Old", this.side.old, "-Result", this.resultFile, "-Version", m.version, ...(run ? ["-Run", run] : [])];
      } else {
        const script = path.join(this.o.dir, "install-update.sh");
        writeFileSync(script, HELPER_SH, { encoding: "utf8", mode: 0o755 });
        command = "/bin/sh";
        args = [script, pid, this.o.appRoot, this.side.staged, this.side.old, this.resultFile, run];
      }
      this.state.installing = { version: m.version, from: this.o.current, skipped: skippedVersions(m.history, this.o.current, m.version) };
      this.save();
      (this.o.runHelper ?? runDetached)(command, args, this.o.dir);
      return true;
    } catch (e) {
      console.error("update install:", e);
      this.state.installing = undefined;
      this.save();
      return false;
    }
  }

  // ---------------------------------------------------------------- the optional models

  /**
   * Downloads these models one after the other ("What's new", the start screen).
   * They are written down until they are here: closing the app does not lose them.
   */
  downloadResources(ids: UpdateResourceId[]): void {
    const known = ids.filter((id) => this.o.resources?.[id]);
    for (const id of known) if (!this.resourceQueue.includes(id)) this.resourceQueue.push(id);
    this.state.resources = [...new Set([...(this.state.resources ?? []), ...known])];
    this.save();
    this.changed();
    void this.runResources();
  }

  /** A model asked for is here, or the person stopped it: it is not resumed at the next start. */
  private settled(id: UpdateResourceId): void {
    if (!this.state.resources?.includes(id)) return;
    this.state.resources = this.state.resources.filter((x) => x !== id);
    this.save();
  }

  /** "Always download extra resources": every optional model not downloaded yet, one at a time. */
  extras(): Promise<void> {
    if (!this.settings.updateExtras) return Promise.resolve();
    const missing = UPDATE_RESOURCES.filter((id) => {
      const r = this.o.resources?.[id];
      if (!r || this.extrasFailed.has(id)) return false;
      const s = r.status();
      return !s.installed && !s.downloading;
    });
    for (const id of missing) if (!this.resourceQueue.includes(id)) this.resourceQueue.push(id);
    return this.runResources();
  }

  private runResources(): Promise<void> {
    this.extrasJob ??= (async () => {
      while (this.resourceQueue.length && !this.stopped) {
        await this.waitResourceHolds();
        const id = this.resourceQueue[0];
        const r = this.o.resources?.[id];
        if (r && !r.status().installed) {
          await r.download().catch(() => {});
          if (this.stopped) return;
          if (!r.status().installed) this.extrasFailed.add(id);
        }
        // One that failed stays asked for (tried again at the next start, or with its button); one paused in Settings does not.
        if (!r?.status().error) this.settled(id);
        this.resourceQueue.shift();
        this.changed();
      }
    })().finally(() => {
      this.extrasJob = null;
    });
    return this.extrasJob;
  }

  /** Models wait like the app's own download (battery, a render), unless the person asked for them now. */
  private async waitResourceHolds(): Promise<void> {
    if (!this.settings.updateExtras) return;
    while (!this.stopped && this.holdReason()) {
      await new Promise<void>((resolve) => {
        const tm = setTimeout(resolve, this.o.holdPollMs ?? 30_000);
        tm.unref?.();
      });
    }
  }
}

/** Starts the helper on its own: it outlives the app. */
/**
 * Starts the helper so that it outlives this app. On Windows a detached process has no console, and
 * PowerShell started that way ends at once without running its script (the update was downloaded and
 * never installed): `start` gives it a console of its own, minimised and then hidden by -WindowStyle.
 * The arguments go in variables, so nothing in a path ("A&B", "100%") is read by cmd as a command.
 */
function runDetached(command: string, args: string[], cwd: string): void {
  const win = process.platform === "win32";
  const all = [command, ...args];
  const child = win
    ? spawn("cmd.exe", ["/d", "/v:off", "/c", `start "" /min ${all.map((_, i) => `"%CHRISCUT_HELPER_${i}%"`).join(" ")}`], {
        cwd,
        env: { ...process.env, ...Object.fromEntries(all.map((a, i) => [`CHRISCUT_HELPER_${i}`, a])) },
        detached: true,
        stdio: "ignore",
        windowsHide: true,
        windowsVerbatimArguments: true,
      })
    : spawn(command, args, { cwd, detached: true, stdio: "ignore" });
  child.on("error", (e) => console.error("update helper:", e));
  child.unref();
}

/**
 * Linux: this program belongs to a package of the system (the `.deb` installed by apt) and the
 * system can ask for the administrator password in a window (`pkexec`), so the app can hand a
 * newer `.deb` to apt by itself. False for a copy unpacked by hand, or with no `pkexec`.
 */
export function ownedByPackage(exe: string): boolean {
  const ok = (command: string, args: string[]) => {
    try {
      return spawnSync(command, args, { stdio: "ignore", timeout: 10_000 }).status === 0;
    } catch {
      return false;
    }
  };
  return ok("dpkg-query", ["-S", exe]) && ok("/bin/sh", ["-c", "command -v pkexec >/dev/null && command -v apt-get >/dev/null"]);
}

/** macOS: files downloaded by the app carry no quarantine, but a copy made from one may; best effort. */
async function clearQuarantine(dir: string): Promise<void> {
  await new Promise<void>((resolve) => {
    const p = spawn("xattr", ["-dr", "com.apple.quarantine", dir], { stdio: "ignore" });
    p.on("error", () => resolve());
    p.on("close", () => resolve());
  });
}

/** macOS: the staged app's ad hoc signature must hold before it replaces the installed one. */
export function codesignVerify(dir: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const p = spawn("codesign", ["--verify", "--deep", "--strict", dir], { stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    p.stderr.on("data", (d: Buffer) => (err += d.toString()));
    p.on("error", reject);
    p.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`codesign: ${err.trim() || code}`))));
  });
}

// ------------------------------------------------------------------ routes

/** The state when the app cannot update itself (the browser, development): only the models. */
export function unsupportedView(current: string, settings: UserSettings, resources?: Partial<Record<UpdateResourceId, UpdateResource>>): AppUpdateView {
  const s = settings.value;
  return {
    supported: false,
    current,
    phase: "idle",
    resources: UPDATE_RESOURCES.flatMap((id) => {
      const r = resources?.[id];
      if (!r) return [];
      const st = r.status();
      return [{ id, size: st.size, installed: st.installed, ...(st.downloading ? { downloading: st.downloading } : {}), ...(st.error ? { error: st.error } : {}) }];
    }),
    installOnQuit: s.updateInstallOnQuit,
    notifyResources: s.updateNotifyResources,
    extras: s.updateExtras,
  };
}

export function registerAppUpdateRoutes(app: Express, o: { updater?: AppUpdater; current: string; settings: UserSettings; resources?: Partial<Record<UpdateResourceId, UpdateResource>> }): void {
  const wrap = (fn: (req: HttpRequest, res: HttpResponse) => Promise<unknown>) => (req: HttpRequest, res: HttpResponse, next: NextFunction) => fn(req, res).catch(next);
  const view = () => o.updater?.view() ?? unsupportedView(o.current, o.settings, o.resources);
  app.get("/api/app-update", (_req, res) => {
    res.json(view());
  });
  app.post(
    "/api/app-update/check",
    wrap(async (_req, res) => {
      await o.updater?.check();
      res.json(view());
    }),
  );
  app.post("/api/app-update/download", (_req, res) => {
    void o.updater?.download();
    res.status(202).json(view());
  });
  app.post("/api/app-update/install", (_req, res) => {
    const ok = o.updater?.restartAndInstall() ?? false;
    res.status(ok ? 202 : 409).json(view());
  });
  app.post(
    "/api/app-update/seen",
    wrap(async (_req, res) => {
      await o.updater?.markSeen();
      res.json(view());
    }),
  );
  app.post("/api/app-update/resources", (req, res) => {
    const ids = Array.isArray(req.body?.ids) ? (req.body.ids as unknown[]).filter((x): x is UpdateResourceId => typeof x === "string" && (UPDATE_RESOURCES as string[]).includes(x)) : [];
    if (o.updater) o.updater.downloadResources(ids);
    else for (const id of ids) void o.resources?.[id]?.download();
    res.status(202).json(view());
  });
}
