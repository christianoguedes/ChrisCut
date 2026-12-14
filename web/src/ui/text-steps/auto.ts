/**
 * S0b Automatic working (docs/TEXT-JOURNEY.md, section 5). Package P8.
 *
 * Automatic = the speech clips already on the timeline (nothing added, nothing
 * reordered), the remembered engine, language automatic (or the one chosen in S1),
 * level Standard, "hide the jumps" on, captions with the last-or-default look (D2).
 * Transcription and the AI pass run as server jobs; this screen shows them (three
 * stage cards, a busy card with the rows of the running stage, the text already
 * transcribed) and opens the review (S2c) by itself when both are done. Nothing is
 * applied here. Cancel stops every job and goes back to S0; "Switch to step by step"
 * keeps what is ready and opens S1.
 */
import type { CutKind } from "../../../../src/core/text-journey.js";
import { LEVEL_KINDS, reviewCuts } from "../../../../src/core/text-journey.js";
import { captionsFromScript, type ScriptDoc, type ScriptSources } from "../../../../src/core/script.js";
import type { CutSuggestion } from "../../../../src/core/transcript.js";
import type { Sources } from "../../../../src/core/edit.js";
import { frameSize, type Project, type SubtitleStyle } from "../../../../src/schema/project.js";
import { fmtNumber, t, tn } from "../../../../src/i18n/index.js";
import { api } from "../../api.js";
import { applyLastOrDefaultCaptionStyle, defaultCaptionStyleId, lastCaptionPreset, lastOrDefaultCaptionStyle, matchingCaptionStyle, savedCaptionStyles } from "../../caption-defaults.js";
import { busyCard, spinner, type BusyCard, type BusyStage } from "../ai-busy.js";
import { h } from "../dom.js";
import { inlineIcon } from "../icons.js";
import { ScriptView } from "../script-view.js";
import { preferredEngine } from "../transcribe-engine.js";
import { registerTextScreen, type TextCtx, type TextScreenModule } from "../text-mode.js";
import type { JobSummary, TranscribeEngine } from "../../../../src/server/types.js";
import { autoFiles } from "./start.js";
import { plainAiReason } from "./cuts.js";
import { assetName, cancelTranscription, fileJob, isRunning, loadJobs, mss, noteEvent, speechSeconds, startTranscriptions, transcribedSet, transcribeLanguage, watchDoc } from "./sources.js";
import { fileState, tokenAt, transcribedFraction } from "./transcribing.js";

/** The kinds of the 3.8 table (in its order) with their label keys, for the "Find cuts" rows. */
const KIND_LABEL: Record<Exclude<CutKind, "pausa">, () => string> = {
  hesitacao: () => t("textStart.kindFillers"),
  som: () => t("textStart.kindSounds"),
  repeticao: () => t("textStart.kindRepeats"),
  erro: () => t("textStart.kindMistakes"),
  fora: () => t("textStart.kindOff"),
};
const kindOf = (reason: string): CutKind => (reason === "outro" ? "fora" : (reason as CutKind));

/**
 * Automatic's third stage ("Create captions"): the project with captions for every
 * speech clip of `doc`, in the last-or-default look (D2, `lastOrDefaultCaptionPreset`),
 * as ONE edit. The look's custom animation (if any) is written into the project first.
 * For the review's next button in Automatic (S2c → E1).
 */
export async function withAutoCaptions(p: Project, sources: Sources, doc: ScriptDoc): Promise<Project> {
  const { width, height } = frameSize(p);
  let patch: Partial<SubtitleStyle> = {};
  await applyLastOrDefaultCaptionStyle(width, height, (x) => (patch = x));
  const next = structuredClone(p);
  const st = next.subtitles.style as Record<string, unknown>;
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) delete st[k];
    else st[k] = v;
  }
  return captionsFromScript(next, sources, doc);
}

/** The name of the look Automatic captions with: the saved style it matches, else "Custom". */
export function autoStyleName(p: Project): string {
  const { width, height } = frameSize(p);
  const fields = lastOrDefaultCaptionStyle(width, height);
  const st = { ...p.subtitles.style } as Record<string, unknown>;
  for (const [k, v] of Object.entries(fields)) {
    if (v === undefined) delete st[k];
    else st[k] = v;
  }
  const id = matchingCaptionStyle(st as SubtitleStyle, width, height) ?? (lastCaptionPreset() ? undefined : defaultCaptionStyleId());
  return savedCaptionStyles().find((s) => s.id === id)?.name ?? t("textStart.styleCustom");
}

/** When this journey's Automatic run started (the elapsed time survives a re-mount). */
const runs = new WeakMap<object, number>();

function mount(host: HTMLElement, ctx: TextCtx): () => void {
  const j = ctx.journey;
  j.mode = "auto";
  if (!runs.has(j)) runs.set(j, Date.now());
  const since = runs.get(j)!;
  const root = h("div", { class: "tsa tsa-auto" });
  host.append(root);
  let destroyed = false;
  let leaving = false;

  // The files: the speech clips already on the timeline (the same filter as S0's Automatic card).
  const p0 = ctx.store.project;
  const files = autoFiles(ctx);
  // Its speech: the clips of those files only (an untranscribed music bed is not one, W1).
  const speech = speechSeconds(p0, ctx.store.media, new Set(files));
  const usual = Math.max(20, 0.06 * speech);
  const styleName = autoStyleName(p0);

  /** Cuts found so far by the running AI pass of each file (`partial` events). */
  const partial = new Map<string, { cuts: CutSuggestion[]; done: number; total: number }>();
  /** When each file's job ended (its bundle with the analysis may still be loading). */
  const endedAt = new Map<string, number>();
  /** Files whose AI pass ended without an analysis, with the reason (the server keeps the transcript and ends the job as done). */
  const passFailed = new Map<string, string>();
  let failure: string | null = null;
  /** Files whose Try again is starting (until their POST answers). */
  const retrying = new Set<string>();

  ctx.setStep(null);
  ctx.timeline.setRows(["suggestions", "words", "speech"]);
  ctx.setChips([
    { title: t("textStart.chipNow"), prompt: t("textStart.chipNow") },
    { title: t("textStart.chipLeft"), prompt: t("textStart.chipLeft") },
    { title: t("textStart.chipLevel"), prompt: t("textStart.chipLevel") },
  ]);

  const stagesEl = h("div", { class: "tsa-stages" });
  const nowHost = h("div", { class: "tsa-now" });
  const readLine = h("div", { class: "tsa-read-line" });
  const textBox = h("div", { class: "tsa-auto-text" });
  root.append(h("div", { class: "tsa-head center" }, h("div", { class: "tsa-titles" }, h("h1", {}, t("textStart.autoTitle")), h("p", {}, t("textStart.autoSub")))), stagesEl, nowHost, readLine, textBox);

  // ---- where things are
  const scripts = () => ctx.scripts();
  const have = () => transcribedSet(ctx);
  const analysed = (id: string) => {
    const b = scripts().get(id);
    if (!b) return false;
    if (b.analysis) return true;
    if (passFailed.has(id)) return false;
    // Ended without an analysis (it failed, or was never asked): done once its bundle had time to load.
    const end = endedAt.get(id);
    return end !== undefined && Date.now() - end > 1500;
  };
  const transcribeDone = () => files.every((id) => have().has(id));
  const findDone = () => files.every((id) => scripts().has(id) && !isRunning(fileJob(id).job) && analysed(id));
  const findFraction = () => {
    if (!files.length) return 1;
    let sum = 0;
    for (const id of files) {
      if (analysed(id) && !isRunning(fileJob(id).job)) sum += 1;
      else {
        const pp = partial.get(id);
        const job = fileJob(id).job;
        if (pp && pp.total > 0) sum += pp.done / pp.total;
        else if (isRunning(job) && have().has(id)) sum += Math.max(0, Math.min(1, ((job!.progress ?? 0.6) - 0.6) / 0.4));
      }
    }
    return sum / files.length;
  };

  /** The cuts found so far (stored analyses, then the partial ones), as the review would list them. */
  const liveScripts = (): ScriptSources => {
    const s: ScriptSources = new Map(scripts());
    for (const [id, pp] of partial) {
      const b = s.get(id);
      if (b && !b.analysis) s.set(id, { transcript: b.transcript, analysis: { display: {}, cuts: pp.cuts, createdAt: "" } });
    }
    return s;
  };

  /** The engine to transcribe with: the remembered one (S1's choice, X5), else Settings' default; null when none is ready. */
  async function engineNow(): Promise<TranscribeEngine | null> {
    try {
      return preferredEngine(await api.transcribeEngines());
    } catch {
      return null;
    }
  }

  /**
   * Try again on every failed file: one transcribed already = only its AI pass again; else
   * transcribed again with the remembered engine (X5).
   */
  async function retryFiles(ids: string[]): Promise<void> {
    failure = null;
    for (const id of ids) {
      passFailed.delete(id);
      endedAt.delete(id);
      retrying.add(id);
    }
    const again = ids.filter((id) => have().has(id));
    const anew = ids.filter((id) => !have().has(id));
    try {
      if (again.length) await startTranscriptions(again, {});
      if (anew.length) {
        const engine = await engineNow();
        if (destroyed) return;
        if (!engine) failure = t("whisper.none");
        else await startTranscriptions(anew, { engine, language: transcribeLanguage() || undefined });
      }
    } finally {
      for (const id of ids) retrying.delete(id);
    }
    if (!destroyed) paint();
  }

  // ---- start the jobs
  async function begin(): Promise<void> {
    failure = null;
    await loadJobs();
    if (destroyed) return;
    const need = files.filter((id) => !have().has(id) && !isRunning(fileJob(id).job));
    // Transcribed but never analysed: the same route runs only the AI pass (no engine: the cached transcript is kept).
    const analyse = files.filter((id) => have().has(id) && scripts().get(id) && !scripts().get(id)!.analysis && !isRunning(fileJob(id).job) && !endedAt.has(id));
    if (need.length) {
      const engine = await engineNow();
      if (destroyed) return;
      if (!engine) {
        failure = t("whisper.none");
        return paint();
      }
      await startTranscriptions(need, { engine, language: transcribeLanguage() || undefined });
    }
    if (analyse.length) await startTranscriptions(analyse, {});
    if (!destroyed) paint();
  }
  async function cancelAll(): Promise<void> {
    leaving = true;
    const running = files.filter((id) => isRunning(fileJob(id).job));
    await Promise.all(running.map((id) => cancelTranscription(id)));
    j.review = null;
    runs.delete(j);
    j.mode = null;
    ctx.go("start");
  }
  const toSteps = () => {
    leaving = true;
    j.mode = "steps";
    j.review = null;
    runs.delete(j);
    ctx.go("sources");
  };

  // ---- painting
  let card: BusyCard | null = null;
  let cardStage = "";
  /** The reason the card's failure shows. */
  let shownFailure = "";
  let view: ScriptView | null = null;
  let viewDoc: unknown = null;

  function stageCard(n: number, state: "done" | "running" | "waiting", title: string, detail: string, bar?: number): HTMLElement {
    const mark = state === "done" ? h("span", { class: "tsa-stage-mark done" }, inlineIcon("check", 16)) : state === "running" ? h("span", { class: "tsa-stage-mark" }, spinner(22)) : h("span", { class: "tsa-stage-mark wait" }, String(n));
    return h(
      "div",
      { class: `tsa-stage ${state}`, "data-stage": String(n), "data-state": state },
      h("div", { class: "tsa-stage-head" }, mark, h("span", { class: "tsa-stage-title" }, title)),
      h("div", { class: "tsa-stage-detail" }, detail),
      bar !== undefined ? h("span", { class: "tsa-bar" }, h("span", { class: "tsa-bar-fill", style: { width: `${Math.round(bar * 100)}%` } })) : null,
    );
  }

  /** Every file whose transcription or AI pass failed, with the reason in plain words (the first one is shown). */
  function failedFiles(): { id: string; reason: string }[] {
    const hv = have();
    const out: { id: string; reason: string }[] = [];
    for (const id of files) {
      // Being started again: its old failure is not this try's answer.
      if (retrying.has(id)) continue;
      const s = fileState(id, hv);
      if (s.kind === "failed") {
        out.push({ id, reason: s.reason });
        continue;
      }
      const why = passFailed.get(id);
      if (why !== undefined && !isRunning(fileJob(id).job) && !scripts().get(id)?.analysis) out.push({ id, reason: t("textCuts.failed", { reason: plainAiReason(why) }) });
    }
    return out;
  }

  /**
   * A file's job ended: when it leaves no analysis, why (S0b's pattern 6). The AI pass that failed ends
   * the job as done with `analysisError` in its result; a job stopped elsewhere, or one that failed after
   * the transcript was stored, leaves none either.
   */
  function noteEnd(id: string, job: JobSummary): void {
    if (scripts().get(id)?.analysis) return;
    const result = job.result as { analysisError?: unknown } | undefined;
    if (job.status === "done" && typeof result?.analysisError === "string") passFailed.set(id, result.analysisError);
    else if (job.status === "canceled") passFailed.set(id, t("textAi.canceled"));
    else if (job.status === "error" && have().has(id)) passFailed.set(id, job.error ?? "");
  }

  function paint(): void {
    if (destroyed || leaving) return;
    const hv = have();
    const tDone = transcribeDone();
    const fDone = tDone && findDone();
    const tFrac = transcribedFraction(files, hv);
    const fFrac = fDone ? 1 : findFraction();
    const pct = Math.round(fFrac * 100);
    stagesEl.replaceChildren(
      stageCard(1, tDone ? "done" : "running", t("textStart.stageTranscribe"), tn("textStart.files", files.length, { speech: mss(speech) })),
      stageCard(2, fDone ? "done" : tDone ? "running" : "waiting", t("textStart.stageFind"), `${t("textStart.levelStandard")} · ${pct}%`, fFrac),
      stageCard(3, "waiting", t("textStart.stageCaptions"), t("textStart.style", { name: styleName })),
    );

    // The busy card: the rows of the running stage.
    const stage = tDone ? "find" : "transcribe";
    const stages: BusyStage[] = [];
    if (stage === "transcribe") {
      for (const id of files) {
        const s = fileState(id, hv);
        stages.push({
          id,
          label: assetName(ctx, id),
          state: s.kind === "ready" || s.kind === "tidying" ? "done" : s.kind === "running" ? "running" : s.kind === "failed" ? "failed" : "waiting",
          detail: s.kind === "running" ? `${Math.round(s.fraction * 100)}%` : s.kind === "tidying" ? t("textStart.tidying") : s.kind === "failed" ? s.reason : undefined,
          count: s.kind === "ready" || s.kind === "tidying" ? t("textStart.ready") : undefined,
        });
      }
    } else {
      const live = liveScripts();
      const cuts = reviewCuts(ctx.doc(), live, { level: "standard", pauseMin: j.pauseMin });
      const n = (k: CutKind) => cuts.filter((c) => c.kind === k).length;
      stages.push({ id: "pausa", label: t("textStart.kindPauses", { s: fmtNumber(j.pauseMin) }), state: "done", count: `${n("pausa")} · ${t("textStart.kindPausesNow")}` });
      const reading = files.find((id) => !analysed(id) || isRunning(fileJob(id).job));
      LEVEL_KINDS.standard
        .filter((k): k is Exclude<CutKind, "pausa"> => k !== "pausa")
        .forEach((k, i) => {
          const count = String(n(k));
          stages.push({ id: k, label: KIND_LABEL[k](), state: fDone ? "done" : "running", count, detail: !fDone && i === 0 && reading ? `${t("textStart.reading", { name: assetName(ctx, reading) })} · ${count}` : count });
        });
      // The timeline's suggestions row follows what is found.
      j.review = cuts;
    }
    const progress = stage === "transcribe" ? tFrac : fFrac;
    if (!card || cardStage !== stage) {
      card?.destroy();
      card = busyCard({ title: t("textStart.now"), stages, progress, startedAt: since, usual: stage === "find" ? usual : undefined, onCancel: () => void cancelAll() });
      cardStage = stage;
      nowHost.replaceChildren(card.el);
    } else card.update({ stages, progress });
    const failedNow = failedFiles();
    const bad = failure ?? failedNow[0]?.reason ?? null;
    // Painted again only when the reason changes (a repaint would swap the buttons under a click).
    if (bad && (!card.failed || bad !== shownFailure)) {
      shownFailure = bad;
      card.fail({
        reason: bad,
        retry: () => {
          const ids = failedFiles().map((f) => f.id);
          if (ids.length) void retryFiles(ids);
          else void begin();
        },
        forward: { label: t("textStart.switchSteps"), act: "auto-steps", onClick: toSteps },
      });
    } else if (!bad) card.resume();
    ctx.timeline.setScan(fDone ? null : stage === "transcribe" ? tFrac : fFrac);

    // The text already transcribed.
    const doc = ctx.doc();
    const first = files.find((id) => scripts().has(id));
    readLine.replaceChildren();
    if (first && doc.tokens.length) readLine.append(inlineIcon("film", 14), h("span", {}, t("textStart.canRead", { name: assetName(ctx, first) })));
    if (doc !== viewDoc) {
      viewDoc = doc;
      textBox.hidden = !doc.tokens.length;
      if (doc.tokens.length) {
        if (!view)
          view = new ScriptView(textBox, {
            doc,
            fileHeaders: false,
            asset: (id) => ({ name: assetName(ctx, id) }),
            onWord: (key) => {
              const k = ctx.doc().tokens.find((x) => x.key === key);
              if (!k || k.cut) return;
              ctx.playback.seek(k.start);
              ctx.playback.play();
            },
          });
        else view.update({ doc });
      }
    }

    ctx.setFooter({
      back: { label: t("textStart.cancel"), onClick: () => void cancelAll() },
      secondary: { label: t("textStart.switchSteps"), onClick: toSteps },
      // Loading only while the review will open by itself; after a failure it waits for Try again (pattern 6).
      next: bad ? { step: t("textStart.reviewCuts"), disabled: true, onClick: () => {} } : { step: t("textStart.reviewCuts"), busy: true, onClick: () => {} },
    });

    // Both done: the review opens by itself (built from the stored analyses).
    if (fDone && !bad) {
      leaving = true;
      j.review = reviewCuts(ctx.doc(), scripts(), { level: "standard", pauseMin: j.pauseMin });
      runs.delete(j);
      setTimeout(() => ctx.go("review"), 0);
    }
  }

  ctx.onEvent((e) => {
    if (e.type === "transcript" && e.partial) {
      if (!files.includes(e.partial.assetId)) return;
      partial.set(e.partial.assetId, { cuts: e.partial.cuts, done: e.partial.chunksDone, total: e.partial.chunksTotal });
      return paint();
    }
    if (e.type === "job" && e.job.type === "transcribe") {
      noteEvent(e);
      const id = e.job.assetId ?? files.find((x) => fileJob(x).job?.id === e.job.id);
      // Only the file's current job counts (an older job's late event is not this run's answer).
      const current = !!id && fileJob(id).job?.id === e.job.id;
      if (id && files.includes(id) && current && !isRunning(e.job)) {
        endedAt.set(id, Date.now());
        noteEnd(id, e.job);
      } else if (id && current && isRunning(e.job)) passFailed.delete(id);
      return paint();
    }
    if (noteEvent(e)) paint();
  });
  const offTime = ctx.playback.onTime((tt) => view?.setPlayhead(tokenAt(ctx.doc().tokens, tt)));
  const offDoc = watchDoc(ctx, paint);
  // The "ended without an analysis" grace and the elapsed time need a tick.
  const tick = window.setInterval(() => {
    if (transcribeDone()) paint();
  }, 1000);

  paint();
  void begin();
  return () => {
    destroyed = true;
    clearInterval(tick);
    offDoc();
    offTime();
    card?.destroy();
    view?.destroy();
    root.remove();
  };
}

export const autoScreen: TextScreenModule = { id: "auto", mount };
registerTextScreen(autoScreen);
