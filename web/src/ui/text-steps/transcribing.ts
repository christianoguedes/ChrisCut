/**
 * S1c Transcribing (docs/TEXT-JOURNEY.md, section 5). Package P8.
 *
 * One row per file being transcribed (state icon, name, thin bar, state text, a ×
 * that cancels that file; a failed file is red with its reason and Try again while
 * the others go on), then the text of the files that are ready (`ScriptView`, a click
 * on a word plays from there). After the transcription itself the same job runs the
 * AI pass that tidies the text: the row reads "tidying the text" then. The next
 * button works while it transcribes.
 */
import type { ScriptToken } from "../../../../src/core/script.js";
import { t } from "../../../../src/i18n/index.js";
import { api } from "../../api.js";
import { spinner } from "../ai-busy.js";
import { h } from "../dom.js";
import { inlineIcon } from "../icons.js";
import { ScriptView } from "../script-view.js";
import { preferredEngine } from "../transcribe-engine.js";
import { aloneBack, aloneOf, toEditor } from "./alone.js";
import { registerTextScreen, type TextCtx, type TextScreenModule } from "../text-mode.js";
import { plainAiReason } from "./cuts.js";
import { assetName, cancelTranscription, fileJob, isRunning, loadJobs, mss, noteEvent, passError, startTranscriptions, transcribedSet, transcribeLanguage, watchDoc } from "./sources.js";

/** The server's job progress: the transcription itself runs up to here, the AI pass after it. */
const TRANSCRIBED_AT = 0.6;

export type FileState =
  | { kind: "ready" }
  | { kind: "tidying" }
  | { kind: "running"; fraction: number; left: number | null }
  | { kind: "queue" }
  | { kind: "failed"; reason: string }
  /** Its job was cancelled (and it has no transcript). */
  | { kind: "canceled" }
  /** No job and no transcript: nothing was asked for this file yet. */
  | { kind: "none" };

/** Where the transcription of one file is, for the rows of S1c (and S0b, S1b). */
export function fileState(assetId: string, transcribed: Set<string>): FileState {
  const { job, error, since } = fileJob(assetId);
  const have = transcribed.has(assetId);
  if (isRunning(job)) {
    if (have || (job!.progress ?? 0) >= TRANSCRIBED_AT) return { kind: "tidying" };
    if (job!.status === "queued") return { kind: "queue" };
    const f = Math.max(0, Math.min(1, (job!.progress ?? 0) / TRANSCRIBED_AT));
    const el = since ? (Date.now() - since) / 1000 : 0;
    return { kind: "running", fraction: f, left: f > 0.05 && el > 1 ? (el * (1 - f)) / f : null };
  }
  if (error && !have) return { kind: "failed", reason: error };
  if (have) return { kind: "ready" };
  if (job?.status === "canceled") return { kind: "canceled" };
  return { kind: "none" };
}

/** How far the transcription of these files got (0..1): a file being tidied counts as transcribed. */
export function transcribedFraction(ids: string[], transcribed: Set<string>): number {
  if (!ids.length) return 1;
  let sum = 0;
  for (const id of ids) {
    const s = fileState(id, transcribed);
    sum += s.kind === "ready" || s.kind === "tidying" ? 1 : s.kind === "running" ? s.fraction : 0;
  }
  return sum / ids.length;
}

/** The played word at a timeline time (the word under the playhead), or null. */
export function tokenAt(tokens: ScriptToken[], time: number): string | null {
  for (const k of tokens) if (!k.cut && k.kind !== "pause" && time >= k.start - 1e-6 && time < k.end) return k.key;
  return null;
}

function mount(host: HTMLElement, ctx: TextCtx, params?: Record<string, unknown>): () => void {
  // Opened alone (S1 from More actions): "Back to the text", and next goes to the editor.
  const alone = aloneOf(params);
  const root = h("div", { class: "tsa tsa-trn" });
  host.append(root);
  // The files of this screen: those S1 sent (or, reopened without them, the untranscribed ones on the timeline).
  let ids: string[] = Array.isArray(params?.assetIds) ? (params!.assetIds as string[]).filter((x) => typeof x === "string") : [];
  if (!ids.length) ids = [...ctx.doc().untranscribed];
  const rowsEl = h("div", { class: "tsa-trn-rows" });
  const textBox = h("div", { class: "tsa-trn-text" });
  root.append(h("div", { class: "tsa-head" }, h("div", { class: "tsa-titles" }, h("h1", {}, t("textStart.trnTitle")), h("p", {}, t("textStart.trnSub")))), rowsEl, textBox);

  ctx.timeline.setRows(["words", "speech"]);
  ctx.setChips(
    [
      { title: t("textStart.chipSoFar"), prompt: t("textStart.chipSoFar") },
      { title: t("textStart.chipNames"), prompt: t("textStart.chipNames") },
      { title: t("textStart.chipBadAudio"), prompt: t("textStart.chipBadAudio") },
    ],
    "text",
  );

  let view: ScriptView | null = null;
  let viewDoc: unknown = null;
  let destroyed = false;

  const paintText = () => {
    const doc = ctx.doc();
    if (doc === viewDoc) return;
    viewDoc = doc;
    textBox.hidden = !doc.tokens.length;
    if (!doc.tokens.length) return;
    const assetInfo = (id: string) => {
      const a = ctx.store.project.assets.find((x) => x.id === id);
      return a ? { name: assetName(ctx, id), type: a.type } : undefined;
    };
    if (!view) {
      view = new ScriptView(textBox, {
        doc,
        asset: assetInfo,
        onWord: (key) => {
          const k = ctx.doc().tokens.find((x) => x.key === key);
          if (!k || k.cut) return;
          ctx.playback.seek(k.start);
          ctx.playback.play();
        },
      });
    } else view.update({ doc });
    view.setPlayhead(tokenAt(doc.tokens, ctx.playback.time()));
  };

  const paintRows = () => {
    const have = transcribedSet(ctx);
    rowsEl.replaceChildren(
      ...ids.map((id) => {
        const s = fileState(id, have);
        // Transcribed, but its AI pass failed (pattern 6): the reason, Try again (the pass only), and the next button goes on without it.
        const why = s.kind === "ready" ? passError(id) : undefined;
        if (why !== undefined) {
          const retry = h("button", { type: "button", class: "tsa-btn", "data-act": "trn-retry" }, inlineIcon("refresh", 15), h("span", {}, t("textStart.retry")));
          retry.onclick = () => void retryPass(id);
          return h(
            "div",
            { class: "tsa-trn-row ready pass-failed", "data-asset": id, "data-state": s.kind, "data-pass": "failed", "data-tip": t("textStart.passFailedTip") },
            h("span", { class: "tsa-trn-mark" }, inlineIcon("warning", 16)),
            h("span", { class: "tsa-trn-name" }, assetName(ctx, id)),
            h("span", { class: "tsa-trn-state", role: "alert" }, t("textStart.passFailed", { reason: plainAiReason(why) })),
            retry,
          );
        }
        const mark =
          s.kind === "ready" ? inlineIcon("check", 16) : s.kind === "running" || s.kind === "tidying" ? spinner(16) : s.kind === "failed" ? inlineIcon("warning", 16) : s.kind === "canceled" ? inlineIcon("close", 16) : h("span", { class: "tsa-circle-sm", "aria-hidden": "true" });
        const fill = s.kind === "ready" || s.kind === "tidying" ? 1 : s.kind === "running" ? s.fraction : 0;
        const text =
          s.kind === "ready"
            ? t("textStart.ready")
            : s.kind === "tidying"
              ? t("textStart.tidying")
              : s.kind === "running"
                ? s.left !== null
                  ? t("textStart.left", { pct: Math.round(s.fraction * 100), time: mss(s.left) })
                  : `${Math.round(s.fraction * 100)}%`
                : s.kind === "failed"
                  ? s.reason
                  : s.kind === "canceled"
                    ? t("textStart.trnCanceled")
                    : t("textStart.queue");
        // A cancelled file keeps its row (it stays untranscribed): Try again starts it once more.
        const stopped = s.kind === "failed" || s.kind === "canceled";
        const row = h(
          "div",
          { class: `tsa-trn-row ${s.kind}`, "data-asset": id, "data-state": s.kind, "data-tip": s.kind === "canceled" ? t("textStart.trnCanceledTip") : undefined },
          h("span", { class: "tsa-trn-mark" }, mark),
          h("span", { class: "tsa-trn-name" }, assetName(ctx, id)),
          stopped ? null : h("span", { class: "tsa-bar" }, h("span", { class: "tsa-bar-fill", style: { width: `${Math.round(fill * 100)}%` } })),
          h("span", { class: "tsa-trn-state", role: s.kind === "failed" ? "alert" : undefined }, text),
        );
        if (stopped) {
          const retry = h("button", { type: "button", class: "tsa-btn", "data-act": "trn-retry" }, inlineIcon("refresh", 15), h("span", {}, t("textStart.retry")));
          retry.onclick = () => void retryFile(id);
          row.append(retry);
        } else if (s.kind !== "ready") {
          const x = h("button", { type: "button", class: "tsa-btn", "data-act": "trn-cancel" }, inlineIcon("close", 15), h("span", {}, t("common.cancel")));
          x.onclick = () => void cancelFile(id);
          row.append(x);
        }
        return row;
      }),
    );
    // Step 1 shows the overall percentage while it transcribes; the compact timeline dims what is not read yet.
    // A cancelled file is not waited for.
    const frac = transcribedFraction(ids.filter((id) => fileState(id, have).kind !== "canceled"), have);
    const busy = frac < 1;
    ctx.setStep(alone ? null : 1, busy && !alone ? `${Math.round(frac * 100)}%` : undefined);
    ctx.timeline.setScan(busy ? frac : null);
    const working = ids.some((id) => {
      const k = fileState(id, have).kind;
      return k !== "ready" && k !== "failed" && k !== "canceled";
    });
    ctx.setFooter(
      alone
        ? { back: aloneBack(ctx, alone), next: { step: t("textStart.nextEditor"), what: working ? t("textStart.goOn") : undefined, onClick: () => toEditor(ctx, alone) } }
        : {
            back: { label: t("textShell.back"), onClick: () => ctx.go("sources") },
            next: { step: t("textStart.nextCuts"), what: working ? t("textStart.goOn") : undefined, onClick: () => ctx.go("cuts") },
          },
    );
  };

  async function retryFile(id: string): Promise<void> {
    let engine;
    try {
      engine = preferredEngine(await api.transcribeEngines()) ?? undefined;
    } catch {
      engine = undefined;
    }
    await startTranscriptions([id], { engine, language: transcribeLanguage() || undefined });
    paintRows();
  }
  /** Try again on a transcribed file whose AI pass failed: the same route runs only the pass (no engine: the transcript is kept). */
  async function retryPass(id: string): Promise<void> {
    await startTranscriptions([id], {});
    if (!destroyed) paintRows();
  }
  async function cancelFile(id: string): Promise<void> {
    await cancelTranscription(id);
    paintRows();
  }

  ctx.onEvent((e) => {
    if (noteEvent(e)) paintRows();
  });
  const offTime = ctx.playback.onTime((tt) => view?.setPlayhead(tokenAt(ctx.doc().tokens, tt)));
  const offDoc = watchDoc(ctx, () => {
    paintText();
    paintRows();
  });
  // The time left ticks on its own.
  const tick = window.setInterval(() => !destroyed && paintRows(), 1000);
  void loadJobs().then(() => !destroyed && paintRows());

  paintRows();
  paintText();
  return () => {
    destroyed = true;
    clearInterval(tick);
    offDoc();
    offTime();
    view?.destroy();
    root.remove();
  };
}

export const transcribingScreen: TextScreenModule = { id: "transcribing", mount };
registerTextScreen(transcribingScreen);
