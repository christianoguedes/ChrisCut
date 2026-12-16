/**
 * S2b Finding cuts (loading) (docs/TEXT-JOURNEY.md, section 5). Package P9.
 *
 * Runs what the chosen level needs before the review: waits for the AI pass that runs
 * after each transcription, or runs it again with the person's instructions
 * (`POST /api/transcripts/:assetId/analyze`), or asks for a summary
 * (`POST /api/text-ai/summary`). A busy card with one row per kind (pattern 2), the
 * text with the marks found so far, Cancel and "go on without waiting". The job
 * outlives the screen: after "go on without waiting" it shows as a top chip
 * (pattern 5) and leaves its cuts as pending suggestions when it ends.
 */
import type { ReviewCut } from "../../../../src/core/text-journey.js";
import { LEVEL_KINDS } from "../../../../src/core/text-journey.js";
import { buildScript, type ScriptDoc } from "../../../../src/core/script.js";
import { fmtNumber, t } from "../../../../src/i18n/index.js";
import type { ServerEvent } from "../../../../src/server/types.js";
import { api, textAiFailure } from "../../api.js";
import { busyCard, topJobs, type BusyStage } from "../ai-busy.js";
import { h } from "../dom.js";
import { ScriptView, type ScriptMark } from "../script-view.js";
import { registerTextScreen, type TextCtx, type TextScreenModule } from "../text-mode.js";
import { aloneBack, aloneOf, aloneParams, toEditor, type Alone } from "./alone.js";
import {
  analysedScripts,
  assetLabel,
  buildReview,
  cutsSession,
  editFiles,
  kindColor,
  kindName,
  levelName,
  pauseCut,
  plainAiReason,
  projectLength,
  refetchBundle,
  reviewDoc,
  reviewScripts,
  sourcesOf,
  startReview,
  tokenAt,
  type Level,
} from "./cuts.js";

/** Words per chunk of the AI pass (CHUNK_WORDS and CHUNK_OVERLAP of src/server/transcript-analysis.ts), to estimate its chunks. */
const CHUNK_WORDS = 1500;
const CHUNK_OVERLAP = 120;
const chunksFor = (words: number) => (words <= CHUNK_WORDS ? 1 : 1 + Math.ceil((words - CHUNK_WORDS) / (CHUNK_WORDS - CHUNK_OVERLAP)));
/** How often the job checks the server's jobs (it also reacts to events while its screen shows). */
const POLL_MS = 1500;
/** Words shown pulsing where the AI is reading. */
const READING_WORDS = 60;

interface FileJob {
  id: string;
  status: "waiting" | "done" | "failed";
  /** The analysis must be a new one (a pass with instructions was asked for): not the one of `oldAt`. */
  needFresh: boolean;
  oldAt: string;
  /** Try again was pressed: an earlier failed pass does not count. */
  retried: boolean;
  /** This job asked the server for the pass (and when). */
  started: number | null;
  error?: string;
  chunksDone: number;
  chunksTotal: number;
  words: number;
  /** A pass is running for it now (and how far: 0.6 and up is the AI pass). */
  running: { progress: number } | null;
}

let seq = 0;

/** The work of S2b. One per journey (in the cuts session); it keeps running when its screen is left. */
export class FindJob {
  readonly id = `find-cuts-${++seq}`;
  readonly startedAt = Date.now();
  readonly files = new Map<string, FileJob>();
  summary: { job: string; status: "running" | "done" | "failed"; progress: number; error?: string } | null = null;
  state: "running" | "done" | "failed" | "canceled" = "running";
  error = "";
  /** Its screen shows it (else it is a top chip). */
  mounted = false;
  /** Its screen was opened alone (from More actions): the chip brings it back alone. */
  alone: Alone | null = null;
  private listeners = new Set<() => void>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private busy = false;
  private again = false;

  constructor(
    public ctx: TextCtx,
    readonly level: Level,
    readonly instructions: string,
    readonly target: number,
  ) {}

  same(level: Level, instructions: string, target: number): boolean {
    return this.level === level && this.instructions === instructions.trim() && (level !== "summary" || this.target === target);
  }

  on(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private notify(): void {
    for (const fn of [...this.listeners]) fn();
    if (!this.mounted && this.state === "running" && topJobs.has(this.id)) topJobs.update(this.id, { progress: this.progress() });
  }

  start(): void {
    const ctx = this.ctx;
    const s = cutsSession(ctx.journey);
    const scripts = analysedScripts(ctx);
    const doc = buildScript(ctx.store.project, sourcesOf(ctx.store), scripts);
    const fresh = this.level !== "summary" && !!this.instructions;
    // Every transcribed file of the edit, then the ones still being transcribed (their pass comes with it).
    const ids = [...editFiles(doc), ...doc.untranscribed];
    for (const id of ids) {
      const words = scripts.get(id)?.transcript.words.length ?? 0;
      const ready = !!scripts.get(id)?.analysis && !fresh;
      this.files.set(id, { id, status: ready ? "done" : "waiting", needFresh: fresh, oldAt: scripts.get(id)?.analysis?.createdAt ?? "", retried: false, started: null, chunksDone: 0, chunksTotal: chunksFor(words), words, running: null });
      if (fresh) {
        s.fresh.add(id);
        s.partial.set(id, []);
      }
    }
    // Files not transcribed and not being transcribed are not part of this (music, a file left out).
    if (this.level === "summary") this.startSummary();
    this.timer = setInterval(() => void this.refresh(), POLL_MS);
    void this.refresh();
  }

  private startSummary(): void {
    const job = `${this.id}-sum-${Date.now().toString(36)}`;
    this.summary = { job, status: "running", progress: 0 };
    const ctx = this.ctx;
    const s = cutsSession(ctx.journey);
    // The target is sent as the person typed it (W4 is left to the job: see the hand-off note).
    api
      .textAiSummary({ targetSeconds: this.target, instructions: this.instructions || undefined, job })
      .then((a) => {
        if (this.state === "canceled" || this.summary?.job !== job) return;
        // Indices of the script the server read (buildScript with its defaults), kept as token keys.
        const doc = buildScript(ctx.store.project, sourcesOf(ctx.store), analysedScripts(ctx));
        s.summary = a.cuts.map((c) => {
          const a0 = Math.max(0, Math.min(c.from, c.to));
          const b0 = Math.min(doc.tokens.length - 1, Math.max(c.from, c.to));
          return { keys: doc.tokens.slice(a0, b0 + 1).filter((k) => !k.cut).map((k) => k.key), ...(c.note ? { note: c.note } : {}) };
        });
        this.summary.status = "done";
        this.summary.progress = 1;
        this.check();
      })
      .catch((e: unknown) => {
        if (this.state === "canceled" || this.summary?.job !== job) return;
        if (textAiFailure(e) === "canceled") return;
        this.summary.status = "failed";
        this.summary.error = (e as Error).message;
        this.check();
      });
  }

  /** Reads the server's jobs and the bundles of the files whose pass ended; starts the passes that are needed. */
  async refresh(): Promise<void> {
    if (this.state !== "running") return;
    if (this.busy) {
      this.again = true;
      return;
    }
    this.busy = true;
    try {
      const at = Date.now();
      let running = new Map<string, { progress: number }>();
      try {
        const list = await api.jobs();
        running = new Map(list.filter((j) => j.type === "transcribe" && j.assetId && (j.status === "queued" || j.status === "running")).map((j) => [j.assetId!, { progress: j.progress }]));
      } catch {
        return; // not reachable now: next time
      }
      for (const f of this.files.values()) {
        if (this.state !== "running") return;
        if (f.status !== "waiting") continue;
        f.running = running.get(f.id) ?? null;
        if (f.running) continue;
        // A pass this job asked for that the jobs read above may not show yet.
        if (f.started !== null && at < f.started) continue;
        const b = await refetchBundle(this.ctx.journey, f.id);
        if (this.state !== "running") return;
        if (!b) {
          // Not transcribed (its transcription failed or was cancelled): nothing to wait for.
          if (f.started === null) f.status = "done";
          continue;
        }
        f.words = b.transcript.words.length;
        if (!f.chunksDone) f.chunksTotal = chunksFor(f.words);
        const ok = !!b.analysis && (!f.needFresh || b.analysis.createdAt !== f.oldAt);
        if (ok) {
          f.status = "done";
          f.chunksDone = f.chunksTotal;
          const s = cutsSession(this.ctx.journey);
          s.fresh.delete(f.id);
          s.partial.delete(f.id);
        } else if (f.started !== null || (b.analysisError && !b.analysis && !f.retried)) {
          // The pass ended without an answer (it failed, or was stopped elsewhere).
          f.status = "failed";
          f.error = b.analysisError || t("textAi.canceled");
        } else {
          await this.startPass(f);
        }
      }
      this.check();
    } finally {
      this.busy = false;
      if (this.again) {
        this.again = false;
        void this.refresh();
      }
    }
  }

  private async startPass(f: FileJob): Promise<void> {
    try {
      await api.analyzeTranscript(f.id, f.needFresh ? this.instructions : undefined);
      f.started = Date.now();
    } catch (e) {
      // 409: a job of that file is running (its transcription): the next check waits for it.
      if ((e as { status?: number }).status === 409) return;
      f.status = "failed";
      f.error = (e as Error).message;
    }
  }

  /** A server event while the screen shows: partial cuts, and a nudge when a job or a transcript changed. */
  onEvent(e: ServerEvent): void {
    if (this.state !== "running") return;
    if (e.type === "transcript" && e.partial) {
      const f = this.files.get(e.assetId);
      if (!f || f.status !== "waiting") return;
      f.chunksDone = e.partial.chunksDone;
      f.chunksTotal = e.partial.chunksTotal;
      cutsSession(this.ctx.journey).partial.set(e.assetId, e.partial.cuts);
      this.publish();
      this.notify();
    } else if ((e.type === "job" && e.job.type === "transcribe" && e.job.assetId && this.files.has(e.job.assetId)) || (e.type === "transcript" && this.files.has(e.assetId))) {
      if (e.type === "job") {
        const f = this.files.get(e.job.assetId!)!;
        f.running = e.job.status === "queued" || e.job.status === "running" ? { progress: e.job.progress } : null;
      }
      void this.refresh();
    } else if (e.type === "text-ai" && this.summary && e.job === this.summary.job && e.state === "running") {
      this.summary.progress = e.progress;
      this.notify();
    }
  }

  /** The cuts found so far as the journey's pending cuts (the compact timeline's ticks, the marks). */
  publish(): ReviewCut[] {
    const { cuts } = buildReview(this.ctx, this.level, null);
    this.ctx.journey.review = cuts;
    return cuts;
  }

  private check(): void {
    if (this.state !== "running") return;
    const files = [...this.files.values()];
    if (files.some((f) => f.status === "waiting") || this.summary?.status === "running") {
      this.publish();
      this.notify();
      return;
    }
    this.stop();
    const failed = files.find((f) => f.status === "failed");
    if (failed || this.summary?.status === "failed") {
      this.state = "failed";
      this.error = failed?.error ?? this.summary?.error ?? "";
      // A pass redone with instructions that failed: the file's earlier full analysis is used again (9.3 X9),
      // so a review opened later (S2 straight to S2c) has its cuts. Try again redoes it.
      this.restoreEarlier();
      this.publish();
      if (!this.mounted) topJobs.done(this.id, { error: t("textCuts.failed", { reason: plainAiReason(this.error) }) });
    } else {
      this.state = "done";
      startReview(this.ctx, this.level);
      if (!this.mounted) topJobs.done(this.id);
    }
    this.notify();
  }

  private stop(): void {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
  }

  /** Files whose pass with instructions did not finish: their earlier analysis counts again (and their partial cuts go). */
  private restoreEarlier(): void {
    const s = cutsSession(this.ctx.journey);
    for (const f of this.files.values()) if (f.status !== "done" && s.fresh.delete(f.id)) s.partial.delete(f.id);
  }

  /** Try again after a failure: the failed files and the summary run again. */
  retry(): void {
    if (this.state !== "failed") return;
    this.state = "running";
    this.error = "";
    const s = cutsSession(this.ctx.journey);
    for (const f of this.files.values()) {
      if (f.status !== "failed") continue;
      f.status = "waiting";
      f.started = null;
      f.error = undefined;
      f.retried = true;
      f.chunksDone = 0;
      // Redone with instructions: its new partial cuts replace the earlier ones again while it runs.
      if (f.needFresh) {
        s.fresh.add(f.id);
        s.partial.set(f.id, []);
      }
    }
    if (this.summary?.status === "failed") this.startSummary();
    this.timer = setInterval(() => void this.refresh(), POLL_MS);
    void this.refresh();
    this.notify();
  }

  /**
   * Stops the pass: the analyses this job asked for (or that are past the transcription)
   * and the summary are aborted on the server. What was found stays (W8).
   */
  cancel(): void {
    if (this.state !== "running") return;
    this.state = "canceled";
    this.stop();
    const s = cutsSession(this.ctx.journey);
    for (const f of this.files.values()) {
      if (f.status !== "waiting") continue;
      if (f.started !== null || (f.running && f.running.progress >= 0.6) || f.chunksDone > 0) void api.cancelTranscribe(f.id).catch(() => {});
      // A pass redone with instructions: the file's earlier analysis is used again.
      if (s.fresh.delete(f.id)) s.partial.delete(f.id);
    }
    if (this.summary?.status === "running") void api.textAiCancel(this.summary.job).catch(() => {});
    topJobs.remove(this.id);
    this.publish();
    this.notify();
  }

  /** Chunks read ÷ chunks to read over every file (and the summary as one more part). */
  progress(): number {
    let done = 0;
    let total = 0;
    for (const f of this.files.values()) {
      total += f.chunksTotal;
      done += f.status === "waiting" ? Math.min(f.chunksDone, f.chunksTotal) : f.chunksTotal;
    }
    if (this.summary) {
      total += 1;
      done += this.summary.status === "running" ? this.summary.progress : 1;
    }
    return total ? done / total : 0;
  }

  /** The first file still being read, and how far into its words. */
  reading(): { id: string; word: number } | null {
    for (const f of this.files.values()) if (f.status === "waiting") return { id: f.id, word: f.chunksTotal ? Math.floor((f.words * f.chunksDone) / f.chunksTotal) : 0 };
    return null;
  }
}

/** The find job of this journey that fits the choices of S2, started (or kept) now. */
function findJob(ctx: TextCtx): FindJob | null {
  const j = ctx.journey;
  if (j.level === "manual") return null;
  const s = cutsSession(j);
  const old = s.find as FindJob | null;
  if (old && old.state !== "canceled" && old.same(j.level, j.instructions, j.targetSeconds)) {
    old.ctx = ctx;
    return old;
  }
  if (old?.state === "running") old.cancel();
  const job = new FindJob(ctx, j.level, j.instructions.trim(), j.targetSeconds);
  s.find = job;
  job.start();
  return job;
}

/** The fixed assistant chips of S2b. */
const chips = () => [t("textCuts.chip.looking"), t("textCuts.chip.tellMe"), t("textCuts.chip.sponsor")].map((x) => ({ title: x, prompt: x }));

export const findingScreen: TextScreenModule = {
  id: "finding",
  mount(host, ctx, params) {
    const j = ctx.journey;
    const alone = aloneOf(params);
    const stay = alone ? aloneParams(alone) : undefined;
    const job = findJob(ctx);
    if (!job) {
      setTimeout(() => ctx.go("cuts", stay));
      return () => {};
    }
    job.mounted = true;
    job.alone = alone;
    topJobs.remove(job.id);
    const offs: (() => void)[] = [];
    const level = job.level;
    const pauseMin = pauseCut();

    ctx.setStep(alone ? null : 2);
    ctx.setChips(chips(), "cuts");
    ctx.timeline.setRows(["suggestions", "words", "speech", "captions"]);

    const cancel = () => {
      job.cancel();
      ctx.go("cuts", stay);
    };
    /** The job goes on as a top chip (pattern 5) while the person is elsewhere. */
    const toChip = () => {
      job.mounted = false;
      if (job.state !== "running") return;
      topJobs.add({ id: job.id, label: t("textShell.step2"), progress: job.progress(), startedAt: job.startedAt, onOpen: () => job.ctx.go("finding", job.alone ? aloneParams(job.alone) : undefined), onCancel: () => job.cancel() });
    };
    const card = busyCard({
      title: t("textCuts.findCard"),
      progress: 0,
      usual: 20,
      startedAt: job.startedAt,
      stages: [],
      actions: [
        { label: t("aiBusy.cancel"), icon: "close", act: "find-cancel", onClick: cancel },
        // Alone, "Back to the text" does the same (the captions are not next).
        ...(alone
          ? []
          : [
              {
                label: t("textCuts.skip"),
                icon: "arrowRight",
                act: "find-skip",
                onClick: () => {
                  toChip();
                  ctx.go("editor");
                },
              },
            ]),
      ],
      onCancel: cancel,
    });
    // The card's own Cancel is hidden (text-steps-b.css): find-cancel above does the same and more.
    const cardBox = h("div", { class: "tf-card" }, card.el);
    const textHost = h("div", { class: "tf-text" });
    host.append(
      h(
        "div",
        { class: "tc-screen tc-finding" },
        h("div", { class: "tc-head" }, h("div", { class: "tc-titles" }, h("h1", { class: "tc-title" }, t("textCuts.findTitle")), h("p", { class: "tc-sub" }, t("textCuts.findSub", { level: levelName(level) })))),
        cardBox,
        textHost,
      ),
    );

    let doc: ScriptDoc = reviewDoc(ctx, reviewScripts(ctx), pauseMin);
    const view = new ScriptView(textHost, {
      doc,
      marks: new Map(),
      asset: (id) => assetLabel(ctx.store.project, id),
      onWord: (key) => {
        const k = doc.tokens.find((x) => x.key === key);
        if (!k || k.cut) return;
        ctx.playback.seek(k.start);
        ctx.playback.play();
      },
    });
    offs.push(() => view.destroy());
    offs.push(ctx.playback.onTime((tt) => view.setPlayhead(tokenAt(doc, tt)?.key ?? null)));

    /** The footer: loading while the review will open by itself; after a failure it waits (pattern 6 is in the card). */
    let footerFailed: boolean | null = null;
    const paintFooter = () => {
      const failed = job.state === "failed";
      if (footerFailed === failed) return;
      footerFailed = failed;
      ctx.setFooter({
        // Alone: back to the text while the AI goes on reading (a top chip); its cuts wait in the editor's Suggestions.
        back: alone ? aloneBack(ctx, alone, toChip) : { label: t("textShell.back"), onClick: cancel },
        next: failed ? { step: t("textCuts.reviewCuts"), disabled: true, onClick: () => {} } : { step: t("textCuts.reviewCuts"), busy: true, onClick: () => {} },
      });
    };
    paintFooter();

    const paint = () => {
      if (job.state === "done") {
        (alone ? toEditor(ctx, alone) : ctx.go("editor"));
        return;
      }
      if (job.state === "canceled") return;
      const cuts = j.review ?? [];
      doc = reviewDoc(ctx, reviewScripts(ctx), pauseMin);
      // Marks: what was found for the level's kinds (wavy, in the kind's colour), and where the AI is reading.
      const marks = new Map<string, ScriptMark>();
      const kinds = new Set(LEVEL_KINDS[level]);
      for (const c of cuts) if (kinds.has(c.kind)) for (const k of c.keys) marks.set(k, { look: "wavy", color: kindColor(c.kind) });
      const at = job.state === "running" ? job.reading() : null;
      let scan: number | null = null;
      if (at) {
        let n = 0;
        for (const k of doc.tokens) {
          if (k.assetId !== at.id || k.cut || (k.wordId !== undefined && k.wordId < at.word)) continue;
          if (scan === null) scan = k.start;
          if (!marks.has(k.key)) marks.set(k.key, { look: "reading" });
          if (++n >= READING_WORDS) break;
        }
      }
      view.update({ doc, marks });
      const len = projectLength(ctx.store);
      ctx.timeline.setScan(scan !== null && len > 0 ? Math.min(1, scan / len) : null);
      // The card: one row per kind the level includes (3.8 order); every AI kind is found in the same pass.
      const count = (k: string) => cuts.filter((c) => c.kind === k).length;
      const filesDone = [...job.files.values()].every((f) => f.status !== "waiting");
      const readingName = at ? (assetLabel(ctx.store.project, at.id)?.name ?? at.id) : "";
      let first = true;
      const stages: BusyStage[] = LEVEL_KINDS[level].map((kind) => {
        if (kind === "pausa") return { id: kind, label: t("textCuts.pausesOver", { n: fmtSeconds(pauseMin) }), state: "done", count: `${count(kind)} · ${t("textCuts.atOnce")}` };
        const done = kind === "fora" && level === "summary" ? job.summary?.status === "done" : filesDone;
        const failed = job.state === "failed" && !done;
        const detail = first && at ? `${t("textCuts.reading", { name: readingName })} · ${count(kind)}` : String(count(kind));
        if (!done) first = false;
        return { id: kind, label: kindName(kind), state: done ? "done" : failed ? "failed" : "running", count: String(count(kind)), detail };
      });
      const progress = job.progress();
      card.update({ stages, progress, usual: usualSeconds(doc) });
      // The step's percentage only while it works.
      if (!alone) ctx.setStep(2, job.state === "running" ? `${Math.round(progress * 100)}%` : undefined);
      paintFooter();
      if (job.state === "failed") {
        card.fail({
          reason: t("textCuts.failed", { reason: plainAiReason(job.error) }),
          retry: () => job.retry(),
          forward: { label: t("textCuts.byHand"), icon: "arrowRight", act: "find-by-hand", onClick: () => (alone ? toEditor(ctx, alone) : ctx.go("editor")) },
        });
      }
    };
    let failedShown = false;
    offs.push(
      job.on(() => {
        // A failure is drawn once (the card's own Try again repaints it).
        if (job.state === "failed") {
          if (failedShown) return;
          failedShown = true;
        } else failedShown = false;
        paint();
      }),
    );
    ctx.onEvent((e) => job.onEvent(e));
    offs.push(
      ctx.store.on((reason) => {
        if ((reason !== "project" && reason !== "media") || job.state !== "running") return;
        job.publish();
        paint();
      }),
    );
    if (job.state === "done") {
      // The job ended while the screen was away: the review opens.
      setTimeout(() => (alone ? toEditor(ctx, alone) : ctx.go("editor")));
    } else {
      if (job.state === "failed") failedShown = true;
      if (job.state === "running") job.publish();
      paint();
      void job.refresh();
    }
    return () => {
      job.mounted = false;
      for (const off of offs) off();
    };
  },
};

/** The usual time of the AI pass (section 4): max(20 s, 0.06 × seconds of speech). */
function usualSeconds(doc: ScriptDoc): number {
  let speech = 0;
  for (const b of doc.blocks) {
    const played = b.tokens.filter((k) => !k.cut);
    if (played.length) speech += played[played.length - 1].end - played[0].start;
  }
  return Math.max(20, 0.06 * speech);
}

/** "10", "1.5" (the pause threshold in the stage's label, in the interface's number format). */
function fmtSeconds(n: number): string {
  return fmtNumber(n, { maximumFractionDigits: 1 });
}

registerTextScreen(findingScreen);
