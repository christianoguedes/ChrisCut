/**
 * The visual log in the editor (the pure part is src/core/visual-log.ts): a
 * text record of what is SEEN in each video or image file, which every
 * assistant reads like a transcript.
 *
 * Two ways to make one, both ending in the same file:
 * - In the chat, with any assistant: `make_visual_log` returns the contact
 *   sheets as images in the tool's result (so they reach Claude through the
 *   Agent SDK and Codex, Gemini and OpenCode through the editor's MCP server),
 *   the assistant describes the scenes and calls `save_visual_log`.
 * - On its own, for the media on the timeline (setting `visualLogAuto`): a few
 *   seconds after the project settles, each file without a log gets a task in
 *   the background lane (it gives way to the person's work, to battery and to a
 *   pause), which sends the sheets to the assistant in use in one-shot requests
 *   (src/server/visual-log-ai.ts). Never without an assistant signed in; a
 *   failure stays on the file as `error` and is not tried again by itself.
 *
 * On disk, in `.chris-cache/<visual log>/<file fingerprint>/` (the fingerprint
 * is the file's content, so a renamed or moved file keeps its log):
 *   plan.json        the scenes and which frames are on which sheet (ffmpeg runs once)
 *   sheet-NNN.jpg    the contact sheets
 *   log.json         the log (`VisualLog`); scenes still without a caption while it is being made
 *   removed          the person removed this file's log: it is not made again by itself
 *
 * The project snapshot carries each file's state (`visualLog`: asset id →
 * queued / running / ready / error).
 *
 * HTTP API (registerVisualLogRoutes):
 *   GET    /api/visual-log/:assetId            the finished log (VisualLog) | 404
 *   POST   /api/visual-log/:assetId {redo?}    makes it now (first in the background lane) → 202 VisualLogStatus
 *   DELETE /api/visual-log/:assetId            removes it (and stops its task)
 */
import type { Express, NextFunction, Request, Response } from "express";
import { existsSync } from "node:fs";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { z } from "zod";
import type { MediaInfo } from "../core/probe.js";
import { CACHE_DIR, hasProxy, proxyPath } from "../core/proxy.js";
import type { TranscriptBundle } from "../core/transcript.js";
import {
  applySave, blankLog, CAPTION_MAX, isComplete, missingScenes, planScenes, planSheets, sceneTable, scenesOfPage, sheetPages, TAG_MAX, TAGS_MAX,
  VISUAL_LOG_VERSION, VisualLogInvalid, visualLogForModel,
  type PlannedScene, type PlannedSheet, type VisualLog, type WrittenLine,
} from "../core/visual-log.js";
import { localeEnglishName, t } from "../i18n/index.js";
import { isAnimationAsset, type Project } from "../schema/project.js";
import { LaneCanceled, type BackgroundLane, type LaneTaskContext } from "./background-lane.js";
import { errorResult, textResult, type ChatExtension, type ToolResult } from "./chat-extensions.js";
import { fileFingerprint } from "./file-fingerprint.js";
import { localizedPath } from "./localized-paths.js";
import type { UserSettings } from "./settings.js";
import type { VisualLogStatus } from "./types.js";
import { NoImageSupport, NoJson, type Describer, type VisionImage } from "./visual-log-ai.js";
import { colourFilters, imageSheet, renderSheet, shotChanges, type PictureSource } from "./visual-log-sheets.js";

/** Changes when the scenes or the sheets would come out different: older plans are made again. */
const PLAN_VERSION = 1;
/** Quiet time (ms) after the last change of the project before automatic logs are queued. */
const SETTLE_MS = 5000;
/** Automatic logs stop after this many failures in a row (no key, no quota…), until something changes. */
const AUTO_FAILURE_LIMIT = 3;
/** Most text `read_visual_log` returns in one call (characters). */
export const READ_CAP = 60_000;

export interface VisualLogHost {
  /** The project folder. */
  dir(): string;
  project(): Project;
  media(): Map<string, MediaInfo>;
  settings: UserSettings;
  lane: BackgroundLane;
  /** A file's cached transcript (null: none): what is said goes next to what is seen. */
  transcript(assetId: string): Promise<TranscriptBundle | null>;
  /** The text read on screen in a file (null: not read): what is written goes next to what is seen. */
  screenText?(assetId: string): Promise<WrittenLine[] | null>;
  /** Who describes the automatic logs right now (null: nobody; see visualLogDescriber). Absent: no automatic logs. */
  describer?: () => Promise<Describer | null>;
  /** A file's state changed: the snapshot should go out. */
  changed(): void;
  /** Quiet time before automatic logs are queued (default SETTLE_MS; tests shorten it). */
  settleMs?: number;
}

/** The scenes and the contact sheets of one file, as cached. */
export interface StoredPlan {
  version: number;
  fingerprint: string;
  kind: "video" | "image";
  duration: number;
  width: number;
  height: number;
  scenes: PlannedScene[];
  sheets: (PlannedSheet & { file: string; width: number; height: number })[];
}

/** An error with the HTTP status (and code) the routes answer with. */
export class VisualLogError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code?: string,
  ) {
    super(message);
  }
}

const laneKey = (fingerprint: string) => `visual-log:${fingerprint}`;

async function writeAtomic(file: string, data: string | Buffer): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${randomUUID().slice(0, 8)}.tmp`;
  await writeFile(tmp, data);
  await rename(tmp, file);
}

async function readJson<T>(file: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(file, "utf8")) as T;
  } catch {
    return null;
  }
}

// ------------------------------------------------------------------ the automatic description

const AUTO_SYSTEM = `You write the visual log of footage for a video editor: a record of what is SEEN, not of what is said.
You get contact sheets of one media file: grids of frames in time order, each frame with a label in its top left corner, "#<scene index> <time in seconds>s". A scene may have one to three frames.
For every scene you are asked about write ONE short factual sentence (at most about 25 words): who or what is on screen, where, what happens, the shot size (close-up, medium shot, wide shot, aerial, screen recording, title card…) and any text on screen, quoted (when a scene lists what is written on screen, read by OCR, quote it from there, corrected by what the frames show).
Describe only what the frames show. Do not guess names, places or facts you cannot see; what is said during a scene is only context. No opinions.
tags (optional): up to five short lowercase keywords of the scene.
Answer only with JSON in the requested format.`;

const AUTO_SCHEMA = {
  type: "object",
  properties: {
    scenes: {
      type: "array",
      items: {
        type: "object",
        properties: { index: { type: "integer" }, caption: { type: "string" }, tags: { type: "array", items: { type: "string" } } },
        required: ["index", "caption"],
        additionalProperties: false,
      },
    },
    summary: { type: "string" },
  },
  required: ["scenes"],
  additionalProperties: false,
};

const AutoAnswer = z.object({
  scenes: z.array(z.object({ index: z.number(), caption: z.string(), tags: z.array(z.string()).nullish() })).default([]),
  summary: z.string().nullish(),
});

/** A caption a little over the limit is cut at a word rather than asked for again (a request with images is not cheap). */
function fitCaption(s: string): string {
  const c = s.replace(/\s+/g, " ").trim();
  if (c.length <= CAPTION_MAX) return c;
  const cut = c.slice(0, CAPTION_MAX - 1);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), CAPTION_MAX - 60)).trimEnd()}…`;
}

const fitTags = (tags: string[] | null | undefined): string[] | undefined => {
  const out = [...new Set((tags ?? []).map((x) => x.trim().toLowerCase()).filter((x) => x && x.length <= TAG_MAX))].slice(0, TAGS_MAX);
  return out.length ? out : undefined;
};

/** The language the captions are written in: the speech's when the file is transcribed, else the app's. */
function captionLanguage(transcript: TranscriptBundle | null): string {
  const code = transcript?.transcript.language;
  return code ? `the language of the speech (language code "${code}")` : localeEnglishName();
}

// ------------------------------------------------------------------ the logs of a project

export class VisualLogs {
  /** Asset id → file fingerprint, for the files that can have a log (videos and images of the open project). */
  private fps = new Map<string, string>();
  /** Fingerprint → scenes of its finished log. */
  private ready = new Map<string, number>();
  /** Fingerprints whose folder was already looked at. */
  private checked = new Set<string>();
  /** Fingerprints whose log the person removed. */
  private dismissed = new Set<string>();
  /** Fingerprint → progress of the work on it now. */
  private working = new Map<string, number>();
  /** Fingerprints waiting in the background lane. */
  private queued = new Set<string>();
  private failed = new Map<string, string>();
  /** Fingerprints the person asked for (with "make again" or not): a task already waiting for the automatic log does what they asked. */
  private asked = new Map<string, { redo: boolean }>();
  /** Plans being made, so two requests for one file run ffmpeg once. */
  private planning = new Map<string, Promise<StoredPlan>>();
  private generation = 0;
  /** The project folder the maps above belong to. */
  private folder = "";
  private timer: NodeJS.Timeout | undefined;
  private lastEmit = 0;
  private emitTimer: NodeJS.Timeout | undefined;
  private sent = "{}";
  private autoFailures = 0;
  private closed = false;

  constructor(private readonly host: VisualLogHost) {
    // Turning the setting on, or another assistant or sign-in, may be what the automatic logs waited for.
    let last = this.autoKey();
    host.settings.on((_s, keyChanged) => {
      const now = this.autoKey();
      if (now !== last || keyChanged) this.kick();
      last = now;
    });
  }

  private autoKey(): string {
    const s = this.host.settings.value;
    return `${s.visualLogAuto}|${s.agent}|${s.agentAuth}`;
  }

  // ---------------------------------------------------------------- state

  snapshot(): Record<string, VisualLogStatus> {
    const out: Record<string, VisualLogStatus> = {};
    for (const [id, fp] of this.fps) {
      if (this.working.has(fp)) out[id] = { state: "running", progress: Math.round(this.working.get(fp)! * 100) / 100 };
      else if (this.queued.has(fp)) out[id] = { state: "queued" };
      else if (this.failed.has(fp)) out[id] = { state: "error", error: this.failed.get(fp)! };
      else if (this.ready.has(fp)) out[id] = { state: "ready", scenes: this.ready.get(fp)! };
    }
    return out;
  }

  /** Tells the host when the states changed (at most a few times a second for progress). */
  private emit(now = true): void {
    if (this.closed) return;
    if (!now && Date.now() - this.lastEmit < 400) {
      this.emitTimer ??= setTimeout(() => {
        this.emitTimer = undefined;
        this.emit();
      }, 400);
      return;
    }
    const next = JSON.stringify(this.snapshot());
    if (next === this.sent) return;
    this.sent = next;
    this.lastEmit = Date.now();
    this.host.changed();
  }

  private cacheDir(): string {
    return localizedPath(path.join(this.host.dir(), CACHE_DIR), "visualLog");
  }
  private fileDir(fingerprint: string): string {
    return path.join(this.cacheDir(), fingerprint);
  }

  private eligible(info: MediaInfo | undefined, assetId: string): info is MediaInfo {
    const asset = this.host.project().assets.find((a) => a.id === assetId);
    return !!asset && !!info && !isAnimationAsset(asset) && !info.hyperframes && (info.kind === "video" || info.kind === "image") && info.width > 0 && info.height > 0;
  }

  /** The file of an asset and its fingerprint; refuses what cannot have a visual log. */
  private async target(assetId: string): Promise<{ info: MediaInfo; fp: string }> {
    if (!this.host.project().assets.some((a) => a.id === assetId)) throw new VisualLogError(404, t("visualLog.noAsset", { assetId }));
    const info = this.host.media().get(assetId);
    if (!this.eligible(info, assetId)) throw new VisualLogError(400, t("visualLog.notVisual"));
    // Cheap when the file did not change (one stat), and right when it did.
    const fp = await fileFingerprint(info.path);
    this.fps.set(assetId, fp);
    return { info, fp };
  }

  /** Reads what is on disk for a file: a finished log, the person's removal. */
  private async check(fp: string): Promise<void> {
    const dir = this.fileDir(fp);
    const log = await readJson<VisualLog>(path.join(dir, "log.json"));
    // The version first: a log of another shape (a newer app's) is not read at all.
    if (log?.version === VISUAL_LOG_VERSION && isComplete(log)) this.ready.set(fp, log.scenes.length);
    else this.ready.delete(fp);
    if (existsSync(path.join(dir, "removed"))) this.dismissed.add(fp);
    else this.dismissed.delete(fp);
    this.checked.add(fp);
  }

  /**
   * The cache folder was cleaned (Settings › Performance): what was read from it
   * is read again, so no file is said to have a log it no longer has. The files
   * whose log the person removed stay removed: their marks are written back, so
   * the automatic path does not send them to the assistant again.
   */
  async forget(): Promise<void> {
    for (const fp of this.dismissed) {
      const dir = this.fileDir(fp);
      await mkdir(dir, { recursive: true }).catch(() => {});
      await writeFile(path.join(dir, "removed"), "").catch(() => {});
    }
    this.checked.clear();
    this.ready.clear();
    this.failed.clear();
    await this.sync();
  }

  /**
   * Follows the project: which files can have a log and which have one. Called
   * after every change of the project (not awaited: fingerprints read the files);
   * automatic logs are queued once the project has been quiet for a while.
   */
  async sync(): Promise<void> {
    if (this.closed) return;
    const gen = ++this.generation;
    const dir = this.host.dir();
    if (dir !== this.folder) {
      // Another project: nothing of the previous one applies.
      for (const fp of this.queued) this.host.lane.cancel(laneKey(fp));
      for (const fp of this.working.keys()) this.host.lane.cancel(laneKey(fp));
      this.fps = new Map();
      this.ready = new Map();
      this.checked = new Set();
      this.dismissed = new Set();
      this.failed = new Map();
      this.autoFailures = 0;
      this.folder = dir;
    }
    const next = new Map<string, string>();
    const media = this.host.media();
    for (const a of this.host.project().assets) {
      const info = media.get(a.id);
      if (!this.eligible(info, a.id)) continue;
      const fp = await fileFingerprint(info.path).catch(() => null);
      if (gen !== this.generation || this.closed) return;
      if (!fp) continue;
      next.set(a.id, fp);
      if (!this.checked.has(fp)) {
        await this.check(fp);
        if (gen !== this.generation || this.closed) return;
      }
    }
    this.fps = next;
    this.emit();
    this.schedule();
  }

  /** Something the automatic logs may have waited for changed (settings, the assistants' sign-in). */
  kick(): void {
    this.autoFailures = 0;
    this.schedule();
  }

  private schedule(): void {
    clearTimeout(this.timer);
    if (this.closed || !this.host.describer) return;
    this.timer = setTimeout(() => void this.queueAuto().catch(() => {}), this.host.settleMs ?? SETTLE_MS);
  }

  /** Asset ids of the video and image files on the timeline, in the order they play. */
  private onTimeline(): string[] {
    const clips = [...this.host.project().clips].sort((a, b) => a.start - b.start);
    return [...new Set(clips.map((c) => c.asset))].filter((id) => this.fps.has(id));
  }

  private async queueAuto(): Promise<void> {
    if (this.closed || !this.host.settings.value.visualLogAuto || this.autoFailures >= AUTO_FAILURE_LIMIT) return;
    const wanted = this.onTimeline().filter((id) => {
      const fp = this.fps.get(id)!;
      return !this.ready.has(fp) && !this.failed.has(fp) && !this.dismissed.has(fp) && !this.working.has(fp) && !this.queued.has(fp);
    });
    if (!wanted.length || !(await this.host.describer?.().catch(() => null))) return;
    for (const id of wanted) this.enqueue(id, this.fps.get(id)!, { auto: true });
    this.emit();
  }

  private enqueue(assetId: string, fp: string, o: { redo?: boolean; front?: boolean; auto?: boolean }): void {
    const dir = this.host.dir();
    const info = this.host.media().get(assetId);
    this.queued.add(fp);
    this.host.lane
      .add(laneKey(fp), "visual-log", t("visualLog.job", { label: info ? path.basename(info.path) : assetId }), (ctx) => this.describe(dir, assetId, fp, ctx, o), { front: o.front })
      .catch(() => {})
      .finally(() => {
        this.queued.delete(fp);
        this.working.delete(fp);
        this.emit();
      });
  }

  // ---------------------------------------------------------------- the plan (scenes and contact sheets)

  private source(info: MediaInfo): PictureSource {
    const base = { width: info.width, height: info.height, duration: info.duration };
    if (info.kind === "image") return { ...base, file: info.path, colour: "", duration: 0, image: true };
    // The proxy is small, already tone mapped and quick to seek in.
    if (hasProxy(this.host.dir(), info)) return { ...base, file: proxyPath(this.host.dir(), info), colour: "", image: false };
    return { ...base, file: info.path, colour: colourFilters(info), image: false };
  }

  private async readPlan(fp: string): Promise<StoredPlan | null> {
    const dir = this.fileDir(fp);
    const plan = await readJson<StoredPlan>(path.join(dir, "plan.json"));
    if (!plan || plan.version !== PLAN_VERSION || plan.fingerprint !== fp || !Array.isArray(plan.sheets) || !plan.sheets.length) return null;
    return plan.sheets.every((s) => existsSync(path.join(dir, s.file))) ? plan : null;
  }

  private async makePlan(info: MediaInfo, fp: string, o: { signal?: AbortSignal; turn?: () => Promise<void>; progress?: (f: number) => void }): Promise<StoredPlan> {
    const dir = this.fileDir(fp);
    const src = this.source(info);
    const cuts = await shotChanges(src, { signal: o.signal, turn: o.turn, progress: (f) => o.progress?.(f * 0.5) });
    const scenes = planScenes(src.duration, cuts);
    const planned = planSheets(scenes, src.duration);
    const sheets: StoredPlan["sheets"] = [];
    let frames = 0;
    for (const [i, sheet] of planned.entries()) {
      await o.turn?.();
      const r = src.image ? await imageSheet(src, o.signal) : await renderSheet(src, sheet.cells, o.signal);
      frames += r.frames;
      const file = `sheet-${String(i + 1).padStart(3, "0")}.jpg`;
      await writeAtomic(path.join(dir, file), r.jpeg);
      sheets.push({ ...sheet, file, width: r.width, height: r.height });
      o.progress?.(0.5 + (0.5 * (i + 1)) / planned.length);
    }
    if (!frames) throw new VisualLogError(422, t("visualLog.noPicture"));
    const plan: StoredPlan = { version: PLAN_VERSION, fingerprint: fp, kind: src.image ? "image" : "video", duration: src.duration, width: info.width, height: info.height, scenes, sheets };
    await writeAtomic(path.join(dir, "plan.json"), JSON.stringify(plan));
    return plan;
  }

  /**
   * The scenes and sheets of a file, from the cache or made now. A task of the
   * background lane (`turn`) and a request of the person's never share the work:
   * the lane's may be holding.
   */
  private async ensurePlan(info: MediaInfo, fp: string, o: { redo?: boolean; signal?: AbortSignal; turn?: () => Promise<void>; progress?: (f: number) => void } = {}): Promise<StoredPlan> {
    const key = `${fp}|${o.turn ? "lane" : "now"}`;
    if (o.redo) {
      await this.planning.get(key)?.catch(() => {});
      await rm(this.fileDir(fp), { recursive: true, force: true });
      this.ready.delete(fp);
      this.dismissed.delete(fp);
    } else {
      const cached = await this.readPlan(fp);
      if (cached) return cached;
    }
    let making = this.planning.get(key);
    if (!making) {
      making = this.makePlan(info, fp, o).finally(() => this.planning.delete(key));
      this.planning.set(key, making);
    }
    return making;
  }

  private async readLog(fp: string, plan?: StoredPlan | null): Promise<VisualLog | null> {
    const log = await readJson<VisualLog>(path.join(this.fileDir(fp), "log.json"));
    if (!log || log.version !== VISUAL_LOG_VERSION || !Array.isArray(log.scenes)) return null;
    // A log of other scenes (the plan was made again): start over.
    if (plan && (log.scenes.length !== plan.scenes.length || log.scenes.some((s, i) => s.start !== plan.scenes[i].start || s.end !== plan.scenes[i].end))) return null;
    return log;
  }

  private async writeLog(fp: string, log: VisualLog): Promise<void> {
    await writeAtomic(path.join(this.fileDir(fp), "log.json"), JSON.stringify(log));
    await rm(path.join(this.fileDir(fp), "removed"), { force: true });
    this.dismissed.delete(fp);
    this.checked.add(fp);
    if (isComplete(log)) {
      this.ready.set(fp, log.scenes.length);
      this.failed.delete(fp);
    } else this.ready.delete(fp);
  }

  private async sheetImages(fp: string, plan: StoredPlan, page: number): Promise<VisionImage[]> {
    const out: VisionImage[] = [];
    for (const s of plan.sheets.filter((x) => x.page === page)) out.push({ data: await readFile(path.join(this.fileDir(fp), s.file)), mimeType: "image/jpeg" });
    return out;
  }

  // ---------------------------------------------------------------- the automatic log (a task of the background lane)

  private async describe(dir: string, assetId: string, fp: string, ctx: LaneTaskContext, o: { redo?: boolean; auto?: boolean }): Promise<void> {
    const info = this.host.media().get(assetId);
    // The project or the file changed while this waited, or the setting was turned off: nothing to do.
    if (this.closed || dir !== this.host.dir() || !this.eligible(info, assetId) || this.fps.get(assetId) !== fp) return;
    const mine = this.asked.get(fp);
    this.asked.delete(fp);
    if (mine) o = { redo: o.redo || mine.redo, auto: false };
    if (o.auto && (!this.host.settings.value.visualLogAuto || this.ready.has(fp) || this.dismissed.has(fp))) return;
    const describer = await this.host.describer?.().catch(() => null);
    if (!describer) {
      if (!o.auto) this.failed.set(fp, t("visualLog.noAssistant"));
      return;
    }
    this.queued.delete(fp);
    this.working.set(fp, 0);
    this.emit();
    const progress = (f: number) => {
      this.working.set(fp, Math.max(0, Math.min(1, f)));
      ctx.progress(f);
      this.emit(false);
    };
    try {
      const plan = await this.ensurePlan(info, fp, { redo: o.redo, signal: ctx.signal, turn: () => ctx.turn(), progress: (f) => progress(f * 0.4) });
      const transcript = await this.host.transcript(assetId).catch(() => null);
      const screen = await this.written(assetId);
      const at = () => new Date().toISOString();
      // A log left half way (the app was closed) goes on from where it stopped.
      let log = (await this.readLog(fp, plan)) ?? blankLog(fp, plan.duration, plan.scenes, describer.id, at());
      const pages = sheetPages(plan.sheets);
      for (let page = 1; page <= pages; page++) {
        const missing = new Set(missingScenes(log));
        const want = scenesOfPage(plan.sheets, page).filter((i) => missing.has(i));
        const summary = page === pages && !log.summary;
        if (want.length || summary) {
          await ctx.turn();
          const answer = await this.askPage(describer, { info, fp, plan, page, pages, want, summary, log, transcript, screen, signal: ctx.signal });
          log = applySave(log, answer, { by: describer.id, at: at() }).log;
          await this.writeLog(fp, log);
        }
        progress(0.4 + (0.6 * page) / pages);
      }
      if (!isComplete(log)) throw new Error(t("visualLog.badAnswer", { detail: "scenes without a description" }));
      this.autoFailures = 0;
    } catch (e) {
      if (ctx.signal.aborted || e instanceof LaneCanceled) throw new LaneCanceled();
      if (e instanceof NoImageSupport) {
        // This assistant cannot see pictures: the files wait for the chat; nothing is wrong with them.
        for (const other of this.queued) this.host.lane.cancel(laneKey(other));
        if (!o.auto) this.failed.set(fp, e.message);
        return;
      }
      this.failed.set(fp, (e as Error).message || t("visualLog.aiError"));
      if (++this.autoFailures >= AUTO_FAILURE_LIMIT) for (const other of this.queued) this.host.lane.cancel(laneKey(other));
    }
  }

  /** One request for a page of sheets: asked again once when the answer is not what was asked. */
  private async askPage(
    describer: Describer,
    p: { info: MediaInfo; fp: string; plan: StoredPlan; page: number; pages: number; want: number[]; summary: boolean; log: VisualLog; transcript: TranscriptBundle | null; screen: WrittenLine[] | null; signal: AbortSignal },
  ): Promise<{ scenes: { index: number; caption: string; tags?: string[] }[]; summary?: string }> {
    const scenes = p.plan.scenes.filter((s) => p.want.includes(s.index));
    const images = scenes.length ? await this.sheetImages(p.fp, p.plan, p.page) : [];
    const lines = [
      `File: ${path.basename(p.info.path)} (${p.plan.kind === "image" ? "an image" : `video, ${p.plan.duration.toFixed(1)} s`}). Contact sheets: page ${p.page} of ${p.pages}.`,
      `Write in ${captionLanguage(p.transcript)}.`,
    ];
    if (scenes.length) lines.push("", `Describe these ${scenes.length} scene${scenes.length === 1 ? "" : "s"}, each one (index: start–end s${p.transcript ? " — what is said during it" : ""}${p.screen?.length ? " — what is written on screen during it, as read by OCR" : ""}):`, sceneTable(scenes, p.transcript?.transcript, p.screen));
    if (p.summary) {
      const done = p.log.scenes.filter((s) => s.caption && !p.want.includes(s.index));
      if (done.length) lines.push("", "Scenes already described:", ...done.map((s) => `${s.index}: ${s.start.toFixed(1)}–${s.end.toFixed(1)}: ${s.caption}`));
      lines.push("", 'Also write "summary": two to five sentences on what the whole file shows from start to end, with the times (s) of its key moments.');
    }
    const prompt = lines.join("\n");
    let problem = "";
    for (let attempt = 0; attempt < 2; attempt++) {
      let raw: unknown;
      try {
        raw = await describer.ask({
          system: AUTO_SYSTEM,
          prompt: attempt === 0 ? prompt : `${prompt}\n\nYour previous answer was invalid:\n${problem}\nAnswer again, only with the JSON in the requested format.`,
          images,
          schema: AUTO_SCHEMA,
          signal: p.signal,
        });
      } catch (e) {
        if (!(e instanceof NoJson)) throw e;
        problem = `it was not valid JSON (${e.message})`;
        continue;
      }
      const r = AutoAnswer.safeParse(raw);
      if (!r.success) {
        problem = r.error.issues.slice(0, 8).map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("\n");
        continue;
      }
      // Scenes that are not on this page were not seen: they are left out.
      const got = new Map<number, { index: number; caption: string; tags?: string[] }>();
      for (const s of r.data.scenes) if (p.want.includes(s.index) && s.caption.trim()) got.set(s.index, { index: s.index, caption: fitCaption(s.caption), ...(fitTags(s.tags) ? { tags: fitTags(s.tags) } : {}) });
      const lacking = p.want.filter((i) => !got.has(i));
      const summary = r.data.summary?.trim();
      const issues = [...(lacking.length ? [`no description for scene${lacking.length === 1 ? "" : "s"} ${lacking.join(", ")}`] : []), ...(p.summary && !summary ? ["the summary is missing"] : [])];
      if (!issues.length) {
        try {
          const answer = { scenes: [...got.values()], ...(p.summary && summary ? { summary } : {}) };
          applySave(p.log, answer, { by: describer.id, at: "" });
          return answer;
        } catch (e) {
          if (!(e instanceof VisualLogInvalid)) throw e;
          issues.push(...e.issues);
        }
      }
      problem = issues.join("\n");
    }
    throw new Error(t("visualLog.badAnswer", { detail: problem.split("\n")[0] }));
  }

  // ---------------------------------------------------------------- what other code asks

  /** The finished visual log of an asset's file, or null (none yet, or not finished). */
  async logOf(assetId: string): Promise<VisualLog | null> {
    try {
      const { fp } = await this.target(assetId);
      const log = await this.readLog(fp);
      return isComplete(log) ? log : null;
    } catch {
      return null;
    }
  }

  /** Makes a file's log now: first in the background lane. */
  async request(assetId: string, o: { redo?: boolean } = {}): Promise<VisualLogStatus> {
    const { fp } = await this.target(assetId);
    if (!this.checked.has(fp)) await this.check(fp);
    if (!o.redo && this.ready.has(fp)) return { state: "ready", scenes: this.ready.get(fp)! };
    if (!(await this.host.describer?.().catch(() => null))) throw new VisualLogError(409, t("visualLog.noAssistant"), "no-assistant");
    this.failed.delete(fp);
    this.autoFailures = 0;
    // The person asked: a removal no longer holds.
    await rm(path.join(this.fileDir(fp), "removed"), { force: true });
    this.dismissed.delete(fp);
    // The lane keeps one task per file: one already waiting as an automatic log reads this when it runs.
    this.asked.set(fp, { redo: !!o.redo || !!this.asked.get(fp)?.redo });
    this.enqueue(assetId, fp, { redo: !!o.redo, front: true });
    this.emit();
    return this.snapshot()[assetId] ?? { state: "queued" };
  }

  /** Removes a file's log and sheets; it is not made again until someone asks. */
  async remove(assetId: string): Promise<void> {
    const { fp } = await this.target(assetId);
    this.host.lane.cancel(laneKey(fp));
    const dir = this.fileDir(fp);
    await rm(dir, { recursive: true, force: true });
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, "removed"), "");
    this.ready.delete(fp);
    this.failed.delete(fp);
    this.dismissed.add(fp);
    this.checked.add(fp);
    this.emit();
  }

  close(): void {
    this.closed = true;
    clearTimeout(this.timer);
    clearTimeout(this.emitTimer);
    for (const fp of new Set([...this.queued, ...this.working.keys()])) this.host.lane.cancel(laneKey(fp));
  }

  // ---------------------------------------------------------------- the assistant's tools

  /** The text read on screen in a file, when there is some (never throws: without it the log is made as before). */
  private async written(assetId: string): Promise<WrittenLine[] | null> {
    const lines = await this.host.screenText?.(assetId).catch(() => null);
    return lines?.length ? lines : null;
  }

  private name(assetId: string): string {
    const info = this.host.media().get(assetId);
    return info ? path.basename(info.path) : assetId;
  }

  private async toolMake(i: Record<string, unknown>): Promise<ToolResult> {
    const assetId = String(i.asset ?? "");
    const page = typeof i.page === "number" ? i.page : 1;
    const { info, fp } = await this.target(assetId);
    const redo = i.redo === true && page === 1;
    if (!redo && page === 1) {
      const log = await this.readLog(fp);
      if (isComplete(log))
        return textResult(`Asset "${assetId}" already has a visual log (${log.scenes.length} scenes, described by ${log.by}). Read it with read_visual_log; call make_visual_log with redo: true only to make it again from scratch.`);
    }
    const lone = !this.working.has(fp);
    if (lone) {
      this.working.set(fp, 0);
      this.emit();
    }
    let plan: StoredPlan;
    try {
      plan = await this.ensurePlan(info, fp, {
        redo,
        progress: (f) => {
          if (!lone) return;
          this.working.set(fp, f);
          this.emit(false);
        },
      });
    } finally {
      if (lone) this.working.delete(fp);
      this.emit();
    }
    const pages = sheetPages(plan.sheets);
    if (!Number.isInteger(page) || page < 1 || page > pages) return errorResult(`Asset "${assetId}" has ${pages} page${pages === 1 ? "" : "s"} of contact sheets: page must be 1–${pages}.`);
    const sheets = plan.sheets.filter((s) => s.page === page);
    const scenes = plan.scenes.filter((s) => scenesOfPage(plan.sheets, page).includes(s.index));
    const transcript = await this.host.transcript(assetId).catch(() => null);
    const screen = await this.written(assetId);
    const images = await this.sheetImages(fp, plan, page);
    const text = [
      `Contact sheets of asset "${assetId}" (${this.name(assetId)}, ${plan.kind === "image" ? "an image" : `${plan.duration.toFixed(1)} s`}): page ${page} of ${pages}, sheet${sheets.length === 1 ? "" : "s"} ${sheets[0].index + 1}${sheets.length > 1 ? `–${sheets[sheets.length - 1].index + 1}` : ""} of ${plan.sheets.length}; the file has ${plan.scenes.length} scene${plan.scenes.length === 1 ? "" : "s"}.`,
      plan.kind === "image"
        ? "The picture above is the whole image: it is scene 0."
        : 'Each cell is one frame, in time order; its label (top left) is "#<scene index> <time in the file, seconds>s". A scene may have one to three frames.',
      "",
      `Scenes on this page (index: start–end s${transcript ? " — what is said during it" : ""}${screen?.length ? " — what is written on screen during it, as read by OCR (a letter may be wrong: trust the frames)" : ""}):`,
      sceneTable(scenes, transcript?.transcript, screen),
      "",
      `Now describe EVERY scene listed, each in one short factual sentence (at most about 25 words) in ${captionLanguage(transcript)}: who or what is on screen, where, what happens, the shot size (close-up, medium shot, wide shot, aerial, screen recording, title card…) and any text on screen, quoted (from the "written" text when there is one, corrected by what the frames show). Describe only what the frames show; what is said is only context. tags (optional): up to five short lowercase keywords.`,
      `Then call save_visual_log({ asset: "${assetId}", page: ${page}, scenes: [{ index, caption, tags? }, …]${page === pages ? ", summary" : ""} }).` +
        (page === pages
          ? " This is the last page: also give summary (two to five sentences on what the whole file shows from start to end, with the times of its key moments)."
          : ` There ${pages - page === 1 ? "is 1 more page" : `are ${pages - page} more pages`}: after saving this one, call make_visual_log({ asset: "${assetId}", page: ${page + 1} }).`),
    ].join("\n");
    return { content: [...images.map((im) => ({ type: "image" as const, data: im.data.toString("base64"), mimeType: im.mimeType })), { type: "text", text }] };
  }

  private async toolSave(i: Record<string, unknown>): Promise<ToolResult> {
    const assetId = String(i.asset ?? "");
    const { fp } = await this.target(assetId);
    const plan = await this.readPlan(fp);
    if (!plan) return errorResult(`No contact sheets were made for asset "${assetId}" yet: call make_visual_log first, look at the sheets, then save.`);
    const log = (await this.readLog(fp, plan)) ?? blankLog(fp, plan.duration, plan.scenes, this.host.settings.value.agent, new Date().toISOString());
    let r: ReturnType<typeof applySave>;
    try {
      r = applySave(log, { scenes: i.scenes ?? [], ...(i.summary !== undefined ? { summary: i.summary } : {}), ...(i.language !== undefined ? { language: i.language } : {}) }, { by: this.host.settings.value.agent, at: new Date().toISOString() });
    } catch (e) {
      if (e instanceof VisualLogInvalid) return errorResult(`Refused, nothing was saved:\n${e.issues.map((x) => `- ${x}`).join("\n")}`);
      throw e;
    }
    await this.writeLog(fp, r.log);
    this.emit();
    const pages = sheetPages(plan.sheets);
    const lines = [`Saved ${r.saved} scene description${r.saved === 1 ? "" : "s"}${i.summary !== undefined ? " and the summary" : ""} of asset "${assetId}".`];
    if (r.missing.length) {
      const missing = new Set(r.missing);
      const where = Array.from({ length: pages }, (_, k) => k + 1).filter((p) => scenesOfPage(plan.sheets, p).some((s) => missing.has(s)));
      lines.push(`Still without a description: scene${r.missing.length === 1 ? "" : "s"} ${r.missing.join(", ")} (make_visual_log page${where.length === 1 ? "" : "s"} ${where.join(", ")}).`);
    }
    if (!r.log.summary) lines.push(r.missing.length ? "The summary is missing too (give it with the last page)." : `Every scene is described. To finish, save the summary: save_visual_log({ asset: "${assetId}", summary }).`);
    if (isComplete(r.log)) lines.push(`The visual log is complete (${r.log.scenes.length} scene${r.log.scenes.length === 1 ? "" : "s"}).`);
    return textResult(lines.join("\n"));
  }

  private async toolRead(i: Record<string, unknown>): Promise<ToolResult> {
    const given = [...(typeof i.asset === "string" && i.asset ? [i.asset] : []), ...(Array.isArray(i.assets) ? (i.assets as unknown[]).map(String) : [])];
    // No file named: the ones on the timeline.
    const ids = [...new Set(given.length ? given : this.onTimeline())];
    if (!ids.length) return errorResult("No video or image on the timeline: name the file with asset (an asset id of the project).");
    const each = Math.max(2000, Math.floor(READ_CAP / ids.length));
    const parts: string[] = [];
    for (const id of ids) {
      let fp: string;
      try {
        fp = (await this.target(id)).fp;
      } catch (e) {
        parts.push(`Asset "${id}": ${(e as Error).message}`);
        continue;
      }
      const log = await this.readLog(fp);
      if (log && (log.summary || log.scenes.some((s) => s.caption))) {
        const transcript = await this.host.transcript(id).catch(() => null);
        const screen = await this.written(id);
        parts.push(visualLogForModel(log, { asset: id, name: this.name(id), transcript: transcript?.transcript, screen, maxChars: each }));
        continue;
      }
      const st = this.snapshot()[id];
      parts.push(
        `Asset "${id}" (${this.name(id)}) has no visual log yet. ` +
          (st?.state === "running" || st?.state === "queued"
            ? `The editor is making it now${st.progress ? ` (${Math.round(st.progress * 100)}%)` : ""}: read it again in a moment, or make it yourself with make_visual_log({ asset: "${id}" }).`
            : `Make it: call make_visual_log({ asset: "${id}" }), describe the scenes on the contact sheets it returns and save them with save_visual_log.`),
      );
    }
    return textResult(parts.join("\n\n---\n\n"));
  }

  /** The assistant's tools (every assistant: the images travel in the tool's result). */
  extension(): ChatExtension {
    const guard = (fn: (i: Record<string, unknown>) => Promise<ToolResult>) => async (i: Record<string, unknown>) => {
      try {
        return await fn(i);
      } catch (e) {
        return errorResult((e as Error).message);
      }
    };
    return {
      tools: {
        make_visual_log: {
          description:
            "Starts the visual log of a video or image file of the project: the record of what is SEEN in it (not the transcript). Returns contact sheets as images (grids of frames, each labelled with its scene index and time) and the list of scenes with their times (and what is said in each, when the file is transcribed, and what is written on screen, when it has been read). Look at the sheets, describe every scene listed in one short factual sentence, then call save_visual_log. A long file has several pages (the text says how many): page (from 1) continues. redo: true (with the first page) makes it again from scratch. The sheets are cached, so calling it again is cheap. Sends frames of this file to the AI provider (covered by the app's terms).",
          shape: { asset: z.string().min(1), page: z.number().int().min(1).optional(), redo: z.boolean().optional() },
          run: guard((i) => this.toolMake(i)),
        },
        save_visual_log: {
          description:
            "Saves your descriptions of the scenes make_visual_log showed you. scenes: [{ index (the scene's index), caption (one short factual sentence: who/what is on screen, where, the action, the shot size, text on screen), tags? (up to five short keywords) }]; summary (with the last page): two to five sentences on what the whole file shows, with the times of its key moments. Pages merge: each call adds to what was saved before, and naming a scene again replaces its description. The log is complete when every scene has a caption and there is a summary; the answer says what is still missing. A scene that does not exist, an empty caption or a caption over 300 characters is refused and nothing is saved.",
          shape: {
            asset: z.string().min(1),
            scenes: z.array(z.object({ index: z.number(), caption: z.string(), tags: z.array(z.string()).optional() })).optional(),
            summary: z.string().optional(),
            page: z.number().int().min(1).optional(),
            language: z.string().optional(),
          },
          run: guard((i) => this.toolSave(i)),
        },
        read_visual_log: {
          description:
            "Reads the visual log of a file as text: its summary and one line per scene with start and end times (seconds in the file), what is on screen, tags and, when the file is transcribed, what is said during the scene, and, when its on-screen text has been read, what is written during it. asset: one asset id; assets: several (long logs are shortened: read one alone to see it whole); neither: every video and image on the timeline. Use it before choosing b-roll or cutaways, to answer what is in the footage and where, and before an auto edit. A file without a log says so and how to make it.",
          shape: { asset: z.string().optional(), assets: z.array(z.string()).max(40).optional() },
          run: guard((i) => this.toolRead(i)),
        },
      },
      label: (name, input) => {
        const asset = typeof input.asset === "string" ? this.name(input.asset) : "";
        if (name === "make_visual_log") return t("visualLog.toolMake", { name: asset });
        if (name === "save_visual_log") return t("visualLog.toolSave", { name: asset });
        if (name === "read_visual_log") return asset ? t("visualLog.toolRead", { name: asset }) : t("visualLog.toolReadAll");
        return undefined;
      },
      prompt: () =>
        [
          "## Visual log (what is seen in the footage)",
          "- A visual log is the text record of what is SEEN in a video or image file: scenes with start and end times, one line each, and a summary. It is the counterpart of the transcript (what is said). Read it with read_visual_log before choosing b-roll or cutaways, when asked what is in the footage or where something shows, and before an auto edit.",
          "- The editor makes it on its own for the media on the timeline (unless that is off in Settings). For a file without one, call make_visual_log: it returns contact sheets (frames labelled with scene and time) that you describe and save with save_visual_log. Making one sends frames of that file to the AI provider, which the app's terms already cover: no need to ask the user first.",
        ].join("\n"),
    };
  }
}

/** Mounts the /api/visual-log routes. */
export function registerVisualLogRoutes(app: Express, logs: VisualLogs): void {
  const wrap = (fn: (req: Request, res: Response) => Promise<unknown>) => (req: Request, res: Response, next: NextFunction) =>
    fn(req, res).catch((e) => {
      if (e instanceof VisualLogError) return void res.status(e.status).json({ error: e.message, ...(e.code ? { code: e.code } : {}) });
      next(e);
    });
  app.get(
    "/api/visual-log/:assetId",
    wrap(async (req, res) => {
      const log = await logs.logOf(String(req.params.assetId));
      if (!log) return void res.status(404).json({ error: t("visualLog.none") });
      res.json(log);
    }),
  );
  app.post(
    "/api/visual-log/:assetId",
    wrap(async (req, res) => {
      res.status(202).json(await logs.request(String(req.params.assetId), { redo: req.body?.redo === true }));
    }),
  );
  app.delete(
    "/api/visual-log/:assetId",
    wrap(async (req, res) => {
      await logs.remove(String(req.params.assetId));
      res.json({ ok: true });
    }),
  );
}
