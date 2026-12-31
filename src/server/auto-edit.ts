/**
 * Auto edit on the server: the checkpoint ("Undo auto edit"), the run the chat
 * card shows (steps, report) and the tools the assistant uses for them.
 *
 * Auto edit is a request to the assistant (src/core/auto-edit.ts builds its
 * `<auto-edit>` block; the `chriscut-auto-edit` skill says how to carry it
 * out). What the server keeps is small:
 *
 *   - a CHECKPOINT: the project file's content when the run starts, in
 *     <project>/.chris-cache/<auto edit>/checkpoint-<id>.json (the folder is
 *     named in the app's language). One at a time: it stays until the next
 *     run starts. Undo writes it back through the same path as
 *     `PUT /api/project`, so the interface follows (and Ctrl+Z still works);
 *   - a RUN (`AutoEditRun`, run.json next to it): the steps the assistant
 *     reports and its final report. Every change is broadcast as
 *     ServerEvent {type: "auto-edit", run}.
 *
 * A run starts when a chat message carries the card's options (`request`,
 * before the assistant's turn: the undo is there even if the assistant never
 * calls a tool) or when the assistant calls `begin_auto_edit` by itself (an
 * automatic edit asked for in plain words). While a run is running a second
 * `begin_auto_edit` is the same run: the checkpoint is never taken twice.
 *
 * A request from the card is also recorded in learning.json (src/core/learning.ts):
 * which options were on and shown, what the person typed, the creativity level and
 * the style. The card's next opening, the row each option sits in and the
 * `recent requests` of the next block come from there.
 *
 * Tools (a ChatExtension, src/server/chat-extensions.ts):
 *   begin_auto_edit({title?})                      → { id, at }
 *   auto_edit_progress({steps, report?, refinements?})  the card's step list; `report` ends the run
 *   ensure_transcripts({assets?, wait_seconds?})   transcribes what has no transcript yet (no cut suggestions)
 *   save_auto_edit_chip({label, meaning, scope})   an option on the card for next time, created by the assistant
 *
 * HTTP API (registerAutoEditRoutes):
 *   GET  /api/auto-edit        { run: AutoEditRun | null, visualLog: boolean, capabilities: { narration: boolean } }
 *   POST /api/auto-edit/undo   { run }   (404: nothing to undo; 409: the assistant is still working)
 */
import type { Express, NextFunction, Request, Response } from "express";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import {
  AUTO_EDIT_CHIPS,
  autoEditBlock,
  autoEditContext,
  chipOn,
  likelyMusic,
  reframeTarget,
  type AutoEditMemory,
  type AutoEditOptions,
  type AutoEditRefinement,
  type AutoEditRun,
  type AutoEditStep,
} from "../core/auto-edit.js";
import { addChip, addRun, chipsFor, findChip, lastRunOf, recentRequests } from "../core/learning.js";
import { MAX_STRETCHES, type Stretch } from "../core/journey.js";
import type { LearningStore } from "./learning.js";
import type { Sources } from "../core/edit.js";
import { CACHE_DIR } from "../core/proxy.js";
import type { TranscriptBundle } from "../core/transcript.js";
import { t, type MessageKey } from "../i18n/index.js";
import { frameSize, type Project } from "../schema/project.js";
import { errorResult, textResult, type ChatExtension } from "./chat-extensions.js";
import { localizedPath } from "./localized-paths.js";
import type { JobSummary, ServerEvent, TranscribeEngines } from "./types.js";

export interface AutoEditHost {
  dir(): string;
  /** The project file: its content is the checkpoint. */
  file(): string;
  project(): Project;
  /** Media info of the assets (kind, duration, sound). */
  sources(): Sources;
  /** Is this sound file music rather than someone speaking (music-check.ts)? */
  music?(assetId: string): Promise<boolean>;
  /** The transcripts (src/server/transcribe.ts). */
  transcripts: {
    read(assetId: string): Promise<TranscriptBundle | null>;
    start(assetId: string, o: { analysis?: boolean; engine?: "elevenlabs" | "local" }): Promise<JobSummary>;
    engines(): TranscribeEngines;
  };
  /** The live state of a job (the transcriptions this waits for). */
  job(id: string): JobSummary | undefined;
  /** Ids of the assets that have a visual log; null when this editor has no visual log. */
  visualLogs?(): string[] | null;
  /** Writes a whole project through the same path as `PUT /api/project`. */
  restore(doc: unknown): Promise<void>;
  emit(ev: ServerEvent): void;
  /** What the app learns about the person's use (learning.json); absent: nothing is recorded. */
  learning?: LearningStore;
  /** What an option of the card needs on this machine (narration: an ElevenLabs key). */
  capabilities?(): { narration: boolean };
  /** A build ended (the run's report): the provisional record of the edit (edit-digest.ts), and the journey's run. */
  built?(run: AutoEditRun): Promise<void> | void;
  /** The build was undone. */
  undone?(run: AutoEditRun): Promise<void> | void;
  /** The assistant's turn ended before the run reported (stopped by the person, or an error). */
  stopped?(run: AutoEditRun): Promise<void> | void;
}

/** An error with the HTTP status the routes answer with. */
export class AutoEditError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** How long `ensure_transcripts` waits by default, and at most (s). */
const WAIT_DEFAULT = 600;
const WAIT_MAX = 1800;
/** Steps and texts the assistant sends are bounded (they are drawn in the card and stored). */
const MAX_STEPS = 24;

const RefinementShape = z.object({ label: z.string().min(2).max(40), message: z.string().min(5).max(300) });
const MAX_MEMORIES = 12;

const StepShape = z.object({
  id: z.string().min(1).max(40),
  label: z.string().min(1).max(160),
  state: z.enum(["pending", "running", "done", "error"]),
  progress: z.number().min(0).max(1).optional(),
  note: z.string().max(300).optional(),
});

/** What `ensure_transcripts` answers for one asset. */
export interface EnsuredTranscript {
  asset: string;
  name: string;
  /** ready: it has a transcript (`new`: made now); running: still transcribing when the wait ended. */
  status: "ready" | "failed" | "skipped" | "running";
  new?: boolean;
  reason?: string;
  progress?: number;
}

export class AutoEdit {
  private current: AutoEditRun | null = null;
  /** The project file `current` was read for (another project, even in the same folder: read again). */
  private loadedFor: string | null = null;
  /** Ends the waits of the turn in course (the person stopped the assistant). */
  private turn = new AbortController();

  constructor(private readonly host: AutoEditHost) {}

  /**
   * One folder per project file: a folder can hold several projects, and the
   * checkpoint of one must never be restored over another.
   */
  private folder(): string {
    return path.join(localizedPath(path.join(this.host.dir(), CACHE_DIR), "autoEdit"), path.basename(this.host.file()));
  }
  private runFile(): string {
    return path.join(this.folder(), "run.json");
  }
  private checkpointFile(id: string): string {
    return path.join(this.folder(), `checkpoint-${id}.json`);
  }
  /** The project kept for a journey's build before it is made (`hold`). */
  private heldFile(plan: string): string {
    return path.join(this.folder(), `held-${plan.replace(/[^\w-]/g, "_")}.json`);
  }
  private stretchFile(): string {
    return path.join(this.folder(), "stretches.json");
  }

  /** The project as it was when a run started (its checkpoint), or null when it is gone. */
  async checkpointOf(runId: string): Promise<unknown | null> {
    try {
      return JSON.parse(await readFile(this.checkpointFile(runId), "utf8"));
    } catch {
      return null;
    }
  }

  /** What the Edit with AI builds of this project file made (docs/AI-JOURNEY.md 5.5), oldest first. */
  async stretches(): Promise<Stretch[]> {
    return (await this.readStretches()).list;
  }

  private async readStretches(): Promise<{ next: number; list: Stretch[] }> {
    try {
      const raw = JSON.parse(await readFile(this.stretchFile(), "utf8")) as { next?: number; list?: Stretch[] };
      const list = Array.isArray(raw.list) ? raw.list.filter((x) => x && typeof x.run === "string" && Array.isArray(x.clips)) : [];
      return { next: Math.max(typeof raw.next === "number" ? raw.next : 1, ...list.map((x) => x.n + 1)), list };
    } catch {
      return { next: 1, list: [] };
    }
  }

  private async writeStretches(st: { next: number; list: Stretch[] }): Promise<void> {
    await mkdir(this.folder(), { recursive: true });
    const tmp = `${this.stretchFile()}.${process.pid}.tmp`;
    await writeFile(tmp, JSON.stringify(st), "utf8");
    await rename(tmp, this.stretchFile());
  }

  /** Writes (or rewrites, for the same run) the stretch of a build; at most MAX_STRETCHES. */
  async putStretch(s: Omit<Stretch, "n">): Promise<Stretch> {
    const st = await this.readStretches();
    const had = st.list.find((x) => x.run === s.run);
    const out: Stretch = { ...s, n: had?.n ?? st.next };
    st.list = st.list.filter((x) => x.run !== s.run);
    st.list.push(out);
    if (!had) st.next++;
    if (st.list.length > MAX_STRETCHES) st.list.splice(0, st.list.length - MAX_STRETCHES);
    await this.writeStretches(st);
    return out;
  }

  /** "Undo" of a build: its stretch is no longer drawn. */
  async stretchUndone(runId: string): Promise<void> {
    const st = await this.readStretches();
    const s = st.list.find((x) => x.run === runId);
    if (!s || s.undone) return;
    s.undone = true;
    await this.writeStretches(st);
  }

  /** Reads the project's last run (once per project file). A run left "running" by a closed app is over. */
  private async ready(): Promise<void> {
    const file = this.host.file();
    if (this.loadedFor === file) return;
    this.loadedFor = file;
    this.current = null;
    try {
      const run = JSON.parse(await readFile(this.runFile(), "utf8")) as AutoEditRun;
      if (run && typeof run.id === "string" && Array.isArray(run.steps)) this.current = run.state === "running" ? { ...run, state: "stopped" } : run;
    } catch {
      /* no run yet */
    }
  }

  private async save(): Promise<void> {
    const run = this.current;
    if (run) {
      await mkdir(this.folder(), { recursive: true });
      const tmp = `${this.runFile()}.${process.pid}.tmp`;
      await writeFile(tmp, JSON.stringify(run), "utf8");
      await rename(tmp, this.runFile());
    }
    this.host.emit({ type: "auto-edit", run });
  }

  /** An auto edit is being made now (its checkpoint must stay). */
  get running(): boolean {
    return this.loadedFor === this.host.file() && this.current?.state === "running";
  }

  /** The current or last run of the open project. */
  async run(): Promise<AutoEditRun | null> {
    await this.ready();
    return this.current;
  }

  /** Another project was opened, or the cache was cleaned: reads the run again and tells the page. */
  async reload(): Promise<void> {
    this.loadedFor = null;
    await this.ready();
    this.host.emit({ type: "auto-edit", run: this.current });
  }

  /** Does this editor have a visual log (another feature's)? */
  hasVisualLog(): boolean {
    return (this.host.visualLogs?.() ?? null) !== null;
  }

  /**
   * Keeps the project file as it is now for the build of the journey `plan` (Edit with AI's
   * "Edit the text", docs/AI-JOURNEY.md 11.5): the project changes before the build, and the
   * build's checkpoint must be the project from before that, so "Undo all" undoes both. Kept
   * once: a second call for the same plan leaves the first; a hold for another plan replaces it.
   */
  async hold(plan: string): Promise<void> {
    await this.ready();
    const file = this.heldFile(plan);
    if (existsSync(file)) return;
    let content: string;
    try {
      content = await readFile(this.host.file(), "utf8");
      JSON.parse(content);
    } catch {
      content = JSON.stringify(this.host.project());
    }
    await mkdir(this.folder(), { recursive: true });
    for (const f of await readdir(this.folder()).catch(() => [] as string[])) if (/^held-.*\.json$/.test(f)) await rm(path.join(this.folder(), f), { force: true });
    await writeFile(file, content, "utf8");
  }

  /**
   * Starts a run: the project file as it is now becomes the checkpoint (the earlier
   * one goes away), or the project kept for its journey (`hold`). While a run is running it
   * is returned as it is: one checkpoint per run.
   */
  async begin(o: { title?: string; options?: AutoEditOptions; journey?: string } = {}): Promise<AutoEditRun> {
    await this.ready();
    if (this.current?.state === "running") {
      if (o.title && !this.current.title) {
        this.current = { ...this.current, title: o.title };
        await this.save();
      }
      return this.current;
    }
    // The file as it is on disk; a file that cannot be read (being written) gives the version in memory.
    let content: string | null = o.journey ? await readFile(this.heldFile(o.journey), "utf8").catch(() => null) : null;
    if (content === null) {
      try {
        content = await readFile(this.host.file(), "utf8");
        JSON.parse(content);
      } catch {
        content = JSON.stringify(this.host.project());
      }
    }
    const id = `${Date.now().toString(36)}-${randomBytes(3).toString("hex")}`;
    await mkdir(this.folder(), { recursive: true });
    for (const f of await readdir(this.folder()).catch(() => [] as string[])) if (/^(checkpoint|held)-.*\.json$/.test(f)) await rm(path.join(this.folder(), f), { force: true });
    await writeFile(this.checkpointFile(id), content, "utf8");
    this.turn = new AbortController();
    this.current = { id, at: Date.now(), state: "running", steps: [], ...(o.title ? { title: o.title } : {}), ...(o.options ? { options: o.options } : {}), ...(o.journey ? { journey: o.journey } : {}) };
    await this.save();
    return this.current;
  }

  /**
   * An auto edit request from the card (a chat message with its options): starts the run
   * and returns the `<auto-edit>` block for the assistant's prompt.
   */
  async request(options: AutoEditOptions, o: { hasText: boolean; text?: string; shown?: string[] }): Promise<string> {
    const opts = await this.resolve(options);
    await this.begin({ options: opts });
    const learning = this.host.learning;
    let recent: string[] = [];
    if (learning) {
      const project = this.host.file();
      // What was typed before this request (this one is not one of its own "recent requests").
      recent = recentRequests(await learning.read());
      const builtIn = AUTO_EDIT_CHIPS.map((c) => c.id as string);
      const on = [...AUTO_EDIT_CHIPS.filter((c) => chipOn(opts, c.id)).map((c) => c.id as string), ...opts.custom.map((c) => c.id)];
      const shown = [...new Set([...(o.shown?.length ? o.shown : builtIn), ...on])];
      await learning
        .update((l) => {
          l.autoEdit.creativity = opts.creativity;
          l.autoEdit.style = opts.style;
          addRun(l, { at: Date.now(), project, on, shown, text: o.hasText ? (o.text ?? "").trim().slice(0, 300) : "", creativity: opts.creativity, style: opts.style, refinements: [] });
        })
        .catch(() => {});
    }
    return this.block(opts, { hasText: o.hasText, recent });
  }

  /**
   * The options with their custom entries as stored: what a request body says a custom option
   * means is not trusted (ids that do not exist, or that belong to another project, are dropped).
   */
  async resolve(options: AutoEditOptions): Promise<AutoEditOptions> {
    if (!options.custom?.length) return { ...options, custom: [] };
    const learning = this.host.learning;
    if (!learning) return { ...options, custom: [] };
    const chips = chipsFor(await learning.read(), this.host.file());
    const custom = options.custom.flatMap((c) => {
      const chip = chips.find((x) => x.id === c.id);
      return chip ? [{ id: chip.id, label: chip.label, meaning: chip.meaning }] : [];
    });
    return { ...options, custom };
  }

  /** A refinement button was pressed: noted on the newest run of this project. */
  async refined(label: string): Promise<void> {
    const text = label.replace(/\s+/g, " ").trim().slice(0, 60);
    if (!text || !this.host.learning) return;
    const project = this.host.file();
    await this.host.learning
      .update((l) => {
        const run = lastRunOf(l, project);
        if (run && run.refinements.length < 10) run.refinements.push(text);
      })
      .catch(() => {});
  }

  /** The memories the assistant said it is following in this run (memory_applied), merged by id. */
  async addMemories(items: AutoEditMemory[]): Promise<void> {
    await this.ready();
    const run = this.current;
    if (!run || run.state !== "running" || !items.length) return;
    const merged = [...(run.memories ?? [])];
    for (const it of items) {
      const at = merged.findIndex((m) => m.id === it.id && m.scope === it.scope);
      if (at >= 0) merged[at] = it;
      else merged.push(it);
    }
    this.current = { ...run, memories: merged.slice(0, MAX_MEMORIES) };
    await this.save();
  }

  /** Was "Undo auto edit" pressed after this instant (ms)? */
  undoneSince(at: number): boolean {
    return this.loadedFor === this.host.file() && !!this.current?.undone && (this.current.undoneAt ?? 0) > at;
  }

  /** What an option needs on this machine. */
  capabilities(): { narration: boolean } {
    return this.host.capabilities?.() ?? { narration: true };
  }

  /** The `<auto-edit>` block: the options and the timeline's media with what is known about each file. */
  async block(options: AutoEditOptions, o: { hasText?: boolean; recent?: string[] } = {}): Promise<string> {
    const p = this.host.project();
    const transcribed: string[] = [];
    for (const id of new Set(p.clips.map((c) => c.asset))) {
      const a = p.assets.find((x) => x.id === id);
      if (a && (a.type === "video" || a.type === "audio") && (await this.host.transcripts.read(id).catch(() => null))) transcribed.push(id);
    }
    return autoEditBlock(options, autoEditContext(p, this.host.sources(), { transcribed, visualLogs: this.host.visualLogs?.() ?? null }, frameSize(p)), o);
  }

  /** The assistant's step list (it replaces the earlier one); `report` ends the run. */
  async progress(steps: AutoEditStep[], report?: string, refinements?: AutoEditRefinement[]): Promise<AutoEditRun> {
    await this.ready();
    if (!this.current) throw new AutoEditError(409, "No auto edit is running: call begin_auto_edit first.");
    const text = report?.trim();
    // Work after an undo starts from the checkpoint again: it can be undone again.
    const { undone: _undone, undoneAt: _undoneAt, ...run } = this.current;
    this.current = {
      ...run,
      steps: steps.slice(0, MAX_STEPS),
      // A follow-up request (a refinement) works on the same run: same checkpoint, running again.
      state: text ? "done" : "running",
      ...(text ? { report: text.slice(0, 6000) } : {}),
      // Given with the report; a later call without them keeps the earlier ones.
      ...(refinements?.length ? { refinements: refinements.slice(0, 4).map((r) => ({ label: r.label.trim(), message: r.message.trim() })) } : {}),
    };
    if (!text) delete this.current.report;
    await this.save();
    if (text) await Promise.resolve(this.host.built?.(this.current)).catch(() => {});
    return this.current;
  }

  /** The assistant's turn ended: a run without a report was stopped (by the person, or an error). */
  async turnEnded(): Promise<void> {
    this.turn.abort();
    this.turn = new AbortController();
    if (this.loadedFor !== this.host.file() || this.current?.state !== "running") return;
    this.current = { ...this.current, state: "stopped" };
    await this.save();
    await Promise.resolve(this.host.stopped?.(this.current)).catch(() => {});
  }

  /** "Undo auto edit": the checkpoint becomes the project again (it stays, until the next run). */
  async undo(): Promise<AutoEditRun> {
    await this.ready();
    const run = this.current;
    if (!run) throw new AutoEditError(404, t("autoEdit.noCheckpoint"));
    if (run.state === "running") throw new AutoEditError(409, t("autoEdit.stillRunning"));
    let doc: unknown;
    try {
      doc = JSON.parse(await readFile(this.checkpointFile(run.id), "utf8"));
    } catch {
      throw new AutoEditError(404, t("autoEdit.noCheckpoint"));
    }
    await this.host.restore(doc);
    this.current = { ...run, undone: true, undoneAt: Date.now() };
    await this.save();
    const project = this.host.file();
    await this.host.learning
      ?.update((l) => {
        const last = lastRunOf(l, project);
        if (last) last.undone = true;
      })
      .catch(() => {});
    await Promise.resolve(this.host.undone?.(this.current)).catch(() => {});
    return this.current;
  }

  /**
   * An option for the card, created by the assistant. Returns the chip's id, or `already` when
   * one with that label exists (a custom one in that scope, or a built-in option).
   */
  async saveChip(o: { label: string; meaning: string; scope: "global" | "project" }): Promise<{ id?: string; already?: boolean }> {
    const learning = this.host.learning;
    if (!learning) throw new AutoEditError(409, "Options cannot be saved in this editor.");
    const label = o.label.replace(/\s+/g, " ").trim();
    const key = label.toLowerCase();
    const format = reframeTarget(frameSize(this.host.project())).aspect;
    if (AUTO_EDIT_CHIPS.some((c) => t(`autoEdit.chip.${c.id}` as MessageKey, { format }).trim().toLowerCase() === key)) return { already: true };
    const project = this.host.file();
    let out: { id?: string; already?: boolean } = {};
    await learning.update((l) => {
      const found = findChip(l, label, o.scope, project);
      out = found ? { id: found.id, already: true } : { id: addChip(l, { label, meaning: o.meaning, scope: o.scope, project, by: "assistant" }).id };
    });
    return out;
  }

  /**
   * Transcribes the assets that have no transcript yet (default: the video and audio files
   * on the timeline, music left out), side by side, with the engine of the settings and
   * without the cut-suggestion pass; waits for them up to `wait` seconds.
   *
   * The engine: the one of the settings; when that is ElevenLabs and it has no key, the
   * local one (free). Never the other way by itself: with "local" chosen and no model
   * here, nothing is sent to ElevenLabs (paid) unless `engine` asks for it.
   */
  async ensureTranscripts(o: { assets?: string[]; wait?: number; engine?: "elevenlabs" | "local" } = {}): Promise<{ engine: "elevenlabs" | "local" | "none"; assets: EnsuredTranscript[] }> {
    await this.ready();
    const p = this.host.project();
    const sources = this.host.sources();
    const src = (id: string) => (sources instanceof Map ? sources.get(id) : sources[id]);
    const named = o.assets !== undefined;
    const ids = o.assets ?? [...new Set([...p.clips].sort((a, b) => a.start - b.start).map((c) => c.asset))].filter((id) => {
      const a = p.assets.find((x) => x.id === id);
      return a?.type === "video" || a?.type === "audio";
    });
    const eng = this.host.transcripts.engines();
    const engine = o.engine ?? (eng[eng.default] ? eng.default : eng.default === "elevenlabs" && eng.local ? "local" : "none");
    // "Local" is what the person chose and it is not ready, while ElevenLabs is: their credits are not spent without asking.
    const paidOnly = engine === "none" && eng.default === "local" && eng.elevenlabs;

    const out: EnsuredTranscript[] = [];
    const waiting: { entry: EnsuredTranscript; job: JobSummary }[] = [];
    for (const id of [...new Set(ids)]) {
      const a = p.assets.find((x) => x.id === id);
      const entry: EnsuredTranscript = { asset: id, name: a?.name ?? (a ? path.basename(a.path) : id), status: "ready" };
      out.push(entry);
      const info = a ? src(id) : undefined;
      if (!a) Object.assign(entry, { status: "failed", reason: "no asset with this id in the project" });
      else if (a.type !== "video" && a.type !== "audio") Object.assign(entry, { status: "skipped", reason: "not a video or audio file" });
      else if (!info) Object.assign(entry, { status: "failed", reason: "the file is missing" });
      else if (!info.hasAudio) Object.assign(entry, { status: "skipped", reason: "no sound" });
      else if (!named && !(await this.host.transcripts.read(id).catch(() => null)) && (likelyMusic(p, id) || (await this.host.music?.(id).catch(() => false)))) Object.assign(entry, { status: "skipped", reason: "looks like background music (name it in `assets` to transcribe it anyway)" });
      else if (await this.host.transcripts.read(id).catch(() => null)) continue;
      else if (paidOnly)
        Object.assign(entry, {
          status: "failed",
          reason:
            'Settings choose local transcription and it is not ready on this computer (its model is not downloaded). ElevenLabs is set up but spends the person\'s credits, so it was not used: ask the person, then call again with engine: "elevenlabs", or they download the local model in Settings › Transcription.',
        });
      else {
        try {
          waiting.push({ entry, job: await this.host.transcripts.start(id, { analysis: false, ...(engine !== "none" ? { engine } : {}) }) });
          Object.assign(entry, { status: "running", new: true });
        } catch (e) {
          Object.assign(entry, { status: "failed", reason: (e as Error).message });
        }
      }
    }

    const signal = this.turn.signal;
    const deadline = Date.now() + Math.max(1, Math.min(WAIT_MAX, o.wait ?? WAIT_DEFAULT)) * 1000;
    let pending = waiting;
    let shown = -1;
    while (pending.length && Date.now() < deadline && !signal.aborted) {
      await new Promise((r) => setTimeout(r, 150));
      const still: typeof pending = [];
      for (const w of pending) {
        const job = this.host.job(w.job.id) ?? w.job;
        // Stored as soon as the words are there, even while a pass the person started goes on after it.
        if (job.status === "done" || (await this.host.transcripts.read(w.entry.asset).catch(() => null))) Object.assign(w.entry, { status: "ready", progress: undefined });
        else if (job.status === "error" || job.status === "canceled") Object.assign(w.entry, { status: "failed", reason: job.error ?? job.status, progress: undefined });
        else {
          w.entry.progress = Math.round(job.progress * 100) / 100;
          still.push(w);
        }
      }
      pending = still;
      // The card's "transcripts" step follows the jobs while it is running.
      const done = waiting.length - pending.length;
      const f = Math.round(((done + pending.reduce((s, w) => s + (w.entry.progress ?? 0), 0)) / waiting.length) * 100) / 100;
      if (f !== shown) {
        shown = f;
        await this.stepProgress("transcripts", f);
      }
    }
    for (const e of out) if (e.progress === undefined) delete e.progress;
    return { engine, assets: out };
  }

  /** Moves the progress of a running step of the run (no-op without such a step). */
  private async stepProgress(id: string, progress: number): Promise<void> {
    const run = this.current;
    const step = run?.state === "running" ? run.steps.find((s) => s.id === id && s.state === "running") : undefined;
    if (!run || !step || step.progress === progress) return;
    this.current = { ...run, steps: run.steps.map((s) => (s === step ? { ...s, progress } : s)) };
    await this.save();
  }

  /** The assistant's tools. */
  extension(): ChatExtension {
    return {
      tools: {
        begin_auto_edit: {
          description:
            'Starts an auto edit: saves the project as it is now as a checkpoint (the person gets "Undo auto edit" in the chat, which brings the whole project back in one step) and opens the run the chat card shows. Call it ONCE, before the first change of an automatic edit (a message with an <auto-edit> block, or a request like "edit this for me"). When the message came from the Auto edit card the checkpoint already exists and this returns that same run; while a run is running, calling it again never takes a second checkpoint. Do not call it for a follow-up refinement of the auto edit you just made (the undo must go back to before all of it). title: a few words naming the edit, in the interface language. Returns { id, at }.',
          shape: { title: z.string().max(120).optional().describe("A short name for this edit (interface language)") },
          run: async (i) => {
            const run = await this.begin({ title: typeof i.title === "string" && i.title.trim() ? i.title.trim() : undefined });
            return textResult({ id: run.id, at: new Date(run.at).toISOString(), note: "Checkpoint saved. Report your steps with auto_edit_progress." });
          },
        },
        auto_edit_progress: {
          description:
            'Shows your steps in the auto edit card of the chat. Send the WHOLE list every time (it replaces the earlier one), in order, labels short and in the interface language: e.g. [{id:"memories",label:"Memories",state:"done"},{id:"transcripts",label:"Transcription",state:"running"},{id:"visual-log",label:"Visual log",state:"pending"},{id:"plan",…},{id:"build",…},{id:"check",…}]. state: pending | running | done | error; progress 0–1 for a running step that knows how far it is (a running step with id "transcripts" is moved by ensure_transcripts itself); note: a few words (what failed, "3 of 5"). Call it when a step starts or ends, not for every tool call. When the edit is finished, send the final list with report: the short report the person reads in the card (Markdown: the length, what you did, what you left out and why); that ends the run. A later refinement of the same edit reports its steps the same way. refinements (with the report): two to four follow-ups made for this edit, each a short label and the full request it sends, in the interface language.',
          shape: {
            steps: z.array(StepShape).max(MAX_STEPS).describe("The whole step list, in order"),
            report: z.string().max(6000).optional().describe("The final report (Markdown, interface language); ends the run"),
            refinements: z.array(RefinementShape).max(4).optional().describe("With the report: follow-ups made for this edit (label: a few words; message: the request the button sends)"),
          },
          run: async (i) => {
            try {
              const run = await this.progress(i.steps as AutoEditStep[], typeof i.report === "string" ? i.report : undefined, i.refinements as AutoEditRefinement[] | undefined);
              return textResult({ ok: true, state: run.state });
            } catch (e) {
              if (e instanceof AutoEditError) return errorResult(e.message);
              throw e;
            }
          },
        },
        ensure_transcripts: {
          description:
            'Makes sure the files have a transcript: starts a transcription for each one that has none (side by side, with the engine chosen in Settings: ElevenLabs or the local whisper; when Settings say ElevenLabs and it has no key, the local one, which is free; never ElevenLabs by itself when Settings say local; no cut suggestions are made, read the words yourself with read_transcript / get_script) and waits for them. assets: asset ids (default: every video and audio file on the timeline; audio that looks like background music is left out unless named). wait_seconds: how long to wait at most (default 600). Returns { engine, assets: [{ asset, name, status, new?, reason?, progress? }] } with status "ready" (has a transcript; new: made now), "failed" (reason: no ElevenLabs key, the local model is not downloaded, the file is missing…), "skipped" (no sound, not a video or audio file, music) or "running" (still transcribing when the wait ended: call again to keep waiting). A failed file is not fatal: go on without speech-based cuts for it and say so in the report.',
          shape: {
            assets: z.array(z.string()).max(200).optional().describe("Asset ids (default: the video and audio files on the timeline)"),
            wait_seconds: z.number().min(1).max(WAIT_MAX).optional().describe("Longest wait in seconds (default 600)"),
            engine: z.enum(["elevenlabs", "local"]).optional().describe('Only when the person asked for this engine (default: the one of Settings). "elevenlabs" spends their credits.'),
          },
          run: async (i) => textResult(await this.ensureTranscripts({ assets: i.assets as string[] | undefined, wait: i.wait_seconds as number | undefined, engine: i.engine as "elevenlabs" | "local" | undefined })),
        },
        save_auto_edit_chip: {
          description:
            'Adds an option to the Auto edit card for next time (once used in an exported video it is also a chip of Edit with AI\'s Request screen), by yourself, when the person\'s request repeats something they asked for before (see "recent requests" in the <auto-edit> block) or when they ask for a button. label: two or three words in the interface language ("Logo in the corner"). meaning: what the option asks of the assistant, in English, as precise as a built-in one ("the person\'s logo from the resources in the top right corner for the whole video, 80% opacity"). scope "global": useful in any video; "project": only for this video\'s material. Not for one-off requests.',
          shape: {
            label: z.string().min(2).max(40).describe("Two or three words, interface language"),
            meaning: z.string().min(10).max(300).describe("What the option asks for, in English"),
            scope: z.enum(["global", "project"]),
          },
          run: async (i) => {
            try {
              const r = await this.saveChip(i as { label: string; meaning: string; scope: "global" | "project" });
              return textResult({ ok: true, ...r });
            } catch (e) {
              return errorResult((e as Error).message);
            }
          },
        },
      },
      label: (name, input) =>
        name === "begin_auto_edit"
          ? t("autoEdit.toolBegin")
          : name === "auto_edit_progress"
            ? typeof input.report === "string" && input.report.trim()
              ? t("autoEdit.toolReport")
              : t("autoEdit.toolProgress", { step: runningLabel(input.steps) })
            : name === "ensure_transcripts"
              ? t("autoEdit.toolTranscripts")
              : name === "save_auto_edit_chip"
                ? t("autoEdit.toolChip", { label: typeof input.label === "string" ? input.label : "…" })
                : undefined,
    };
  }
}

/** The step in course of a list the assistant sent (its label), for the chat's tool line. */
function runningLabel(steps: unknown): string {
  const list = Array.isArray(steps) ? (steps as Partial<AutoEditStep>[]) : [];
  const s = list.find((x) => x?.state === "running") ?? list.filter((x) => x?.state === "done").at(-1);
  return typeof s?.label === "string" ? s.label : "…";
}

export function registerAutoEditRoutes(app: Express, ae: AutoEdit): void {
  const wrap = (fn: (req: Request, res: Response) => Promise<unknown>) => (req: Request, res: Response, next: NextFunction) =>
    fn(req, res).catch((e: unknown) => {
      if (e instanceof AutoEditError) res.status(e.status).json({ error: e.message });
      else next(e);
    });
  app.get(
    "/api/auto-edit",
    wrap(async (_req, res) => {
      res.json({ run: await ae.run(), visualLog: ae.hasVisualLog(), capabilities: ae.capabilities() });
    }),
  );
  app.post(
    "/api/auto-edit/undo",
    wrap(async (_req, res) => {
      res.json({ run: await ae.undo() });
    }),
  );
}
