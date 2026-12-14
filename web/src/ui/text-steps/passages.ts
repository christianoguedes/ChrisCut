/**
 * S1b Passages of one file (docs/TEXT-JOURNEY.md, section 5). Package P8.
 *
 * The whole transcript of one file (`assetDoc`, not only what is on the timeline);
 * click and drag over words marks a passage (green), a click on a mark unmarks it,
 * dragging over a mark extends it, a plain click on a word plays the file from there.
 * The marks are source-time ranges in the journey's Sources draft (first word start −
 * DEFAULT_PAD, last word end + DEFAULT_PAD, clamped to the file): nothing is applied
 * here, S1's next button applies them. A file without a transcript is transcribed
 * right here first (busy card in place of the text).
 */
import type { SourceRow } from "../../../../src/core/text-journey.js";
import { assetDoc } from "../../../../src/core/text-journey.js";
import type { ScriptDoc } from "../../../../src/core/script.js";
import { DEFAULT_PAD } from "../../../../src/core/transcript.js";
import { t, tn } from "../../../../src/i18n/index.js";
import { api, textAiFailure } from "../../api.js";
import { busyButton, busyCard, type BusyButton, type BusyCard } from "../ai-busy.js";
import { h } from "../dom.js";
import { inlineIcon } from "../icons.js";
import { player } from "../player.js";
import { ScriptView, type ScriptMark } from "../script-view.js";
import { chooseEngine, preferredEngine } from "../transcribe-engine.js";
import { registerTextScreen, type TextCtx, type TextScreenModule } from "../text-mode.js";
import { applyDraft, assetDuration, assetName, assetUrl, cancelTranscription, ensureDraft, loadJobs, noteEvent, startTranscriptions, transcribedSet, transcribeLanguage, watchDoc } from "./sources.js";
import { aloneBack, aloneOf, aloneParams, toEditor } from "./alone.js";
import { fileState } from "./transcribing.js";

type Range = { from: number; to: number };

/** Source ranges sorted and merged (touching or overlapping ones become one). */
export function mergePicks(list: Range[], len: number): Range[] {
  const max = len > 0 ? len : Infinity;
  const sorted = list
    .map((r) => ({ from: Math.max(0, Math.min(r.from, r.to)), to: Math.min(max, Math.max(r.from, r.to)) }))
    .filter((r) => r.to - r.from > 1e-6)
    .sort((a, b) => a.from - b.from);
  const out: Range[] = [];
  for (const r of sorted) {
    const last = out[out.length - 1];
    if (last && r.from <= last.to + 1e-6) last.to = Math.max(last.to, r.to);
    else out.push({ ...r });
  }
  return out;
}

/** A passage from words: first word start − DEFAULT_PAD to last word end + DEFAULT_PAD, clamped to the file. */
export function pickOf(first: { srcStart: number }, last: { srcEnd: number }, len: number): Range {
  return { from: Math.max(0, first.srcStart - DEFAULT_PAD), to: len > 0 ? Math.min(len, last.srcEnd + DEFAULT_PAD) : last.srcEnd + DEFAULT_PAD };
}

/** A job id of our own for the text-ai routes (so Cancel can reach the job while the POST waits). */
const jobId = () => `pas-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

function mount(host: HTMLElement, ctx: TextCtx, params?: Record<string, unknown>): () => void {
  // Opened alone: from More actions (its marks are applied by its own next, one undo, then the editor),
  // or from S1 opened alone (`from: "sources"`: back there, as in the journey).
  const alone = aloneOf(params);
  const direct = !!alone && alone.from !== "sources";
  if (direct) ctx.journey.sources = null;
  // The file asked for; without one, the first file of the edit.
  const assetId = typeof params?.assetId === "string" && params.assetId ? params.assetId : (ctx.doc().tokens[0]?.assetId ?? ctx.doc().untranscribed[0] ?? "");
  if (!assetId) {
    setTimeout(() => (alone ? toEditor(ctx, alone) : ctx.go("sources")));
    return () => {};
  }
  /** Back to S1 (alone when S1 was). */
  const toSources = () => ctx.go("sources", alone ? aloneParams(alone, { keep: true }) : undefined);
  const root = h("div", { class: "tsa tsa-pas" });
  host.append(root);
  const name = assetName(ctx, assetId);
  let destroyed = false;
  let view: ScriptView | null = null;
  let doc: ScriptDoc | null = null;
  let card: BusyCard | null = null;
  let suggesting: BusyButton | null = null;
  let suggestJob: string | null = null;
  let findAt = -1;

  ctx.setStep(alone ? null : 1);
  ctx.timeline.setRows(["clips", "speech"]);

  const row = (): SourceRow | undefined => {
    const rs = ensureDraft(ctx);
    return rs.find((r) => r.assetId === assetId);
  };
  const len = () => assetDuration(ctx, assetId) || row()?.duration || 0;
  const picks = (): Range[] => row()?.picks ?? [];
  const setPicks = (list: Range[]) => {
    const r = row();
    if (!r) return;
    const m = mergePicks(list, len());
    if (m.length) r.picks = m;
    else delete r.picks;
    paintMarks();
    paintFooter();
  };

  // ---- header
  const findBtn = h("button", { type: "button", class: "tsa-btn", "data-act": "pas-find" }, inlineIcon("search", 15), h("span", {}, t("textStart.find")));
  const suggestBtn = h("button", { type: "button", class: "tsa-btn", "data-act": "pas-suggest" }, inlineIcon("wand", 15), h("span", {}, t("textStart.suggest")));
  const clearBtn = h("button", { type: "button", class: "tsa-btn", "data-act": "pas-clear" }, inlineIcon("close", 15), h("span", {}, t("textStart.clear")));
  const findInput = h("input", { type: "search", class: "tsa-find", placeholder: t("textStart.findPlaceholder"), "data-tip": t("textStart.findTip"), "aria-label": t("textStart.find") });
  const findRow = h("div", { class: "tsa-find-row", hidden: true }, inlineIcon("search", 15), findInput);
  const textBox = h("div", { class: "tsa-pas-text" });
  const count = h("div", { class: "tsa-pas-count" });
  root.append(
    h("div", { class: "tsa-head" }, h("div", { class: "tsa-titles" }, h("h1", {}, name), h("p", {}, t("textStart.pasSub"))), findBtn, suggestBtn, clearBtn),
    findRow,
    textBox,
    count,
  );

  findBtn.onclick = () => {
    findRow.hidden = !findRow.hidden;
    if (!findRow.hidden) findInput.focus();
  };
  findInput.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      findRow.hidden = true;
      return;
    }
    if (e.key !== "Enter" || !doc || !view) return;
    e.preventDefault();
    const q = findInput.value.trim().toLocaleLowerCase();
    if (!q) return;
    const toks = doc.tokens;
    for (let n = 1; n <= toks.length; n++) {
      const i = (findAt + n) % toks.length;
      if (toks[i].kind === "word" && (toks[i].said ?? toks[i].text).toLocaleLowerCase().includes(q)) {
        findAt = i;
        view.reveal(toks[i].key);
        view.setPlayhead(toks[i].key);
        return;
      }
    }
  });
  clearBtn.onclick = () => setPicks([]);
  suggestBtn.onclick = () => void suggest();

  async function suggest(): Promise<void> {
    // One job at a time: one still running is stopped on the server first.
    if (suggestJob) void api.textAiCancel(suggestJob).catch(() => {});
    const job = jobId();
    suggestJob = job;
    const before = picks();
    if (!suggesting) {
      suggesting = busyButton(suggestBtn, {
        label: t("textStart.looking"),
        onCancel: () => {
          if (suggestJob) void api.textAiCancel(suggestJob).catch(() => {});
          suggestJob = null;
          suggesting = null;
        },
      });
    }
    try {
      const r = await api.textAiPassages({ assetId, job, ...(ctx.journey.instructions ? { instructions: ctx.journey.instructions } : {}) });
      if (destroyed || suggestJob !== job) return;
      const words = ctx.scripts().get(assetId)?.transcript.words ?? [];
      const byId = new Map(words.map((w) => [w.id, w]));
      const add: Range[] = [];
      for (const x of r.ranges) {
        const a = byId.get(x.from);
        const b = byId.get(x.to);
        if (a && b) add.push(pickOf({ srcStart: a.start }, { srcEnd: b.end }, len()));
      }
      setPicks(add);
      const b = suggesting;
      suggesting = null;
      suggestJob = null;
      b?.done(tn("textStart.marked", picks().length), { onUndo: () => setPicks(before) });
    } catch (e) {
      if (destroyed || suggestJob !== job) return;
      suggestJob = null;
      if (textAiFailure(e) === "canceled") {
        suggesting?.reset();
        suggesting = null;
        return;
      }
      suggesting?.fail({ reason: (e as Error).message, retry: () => void suggest() });
    }
  }

  // ---- marks
  const marksOf = (d: ScriptDoc): Map<string, ScriptMark> => {
    const m = new Map<string, ScriptMark>();
    const ps = picks();
    if (!ps.length) return m;
    for (const k of d.tokens) {
      const mid = (k.srcStart + k.srcEnd) / 2;
      const i = ps.findIndex((p) => mid >= p.from && mid <= p.to);
      if (i >= 0) m.set(k.key, { look: "pick", id: `p${i}` });
    }
    return m;
  };
  function paintMarks(): void {
    if (view && doc) view.update({ marks: marksOf(doc) });
    const ps = picks();
    // The count only (9.3 X4): no total length.
    count.textContent = ps.length ? tn("textStart.marked", ps.length) : "";
    count.hidden = !ps.length;
  }

  function paintFooter(): void {
    const n = picks().length;
    const what = n ? tn("textStart.usesOnly", n) : t("textStart.usesWhole");
    if (direct && alone) {
      // Alone: the marks go into the edit now (one undo), then the editor.
      ctx.setFooter({
        back: aloneBack(ctx, alone),
        next: {
          step: t("textStart.nextEditor"),
          what,
          onClick: () => {
            if (!applyDraft(ctx, ensureDraft(ctx))) return ctx.message(t("script.editFailed"), "error");
            toEditor(ctx, alone);
          },
        },
      });
      return;
    }
    ctx.setFooter({
      back: { label: t("textStart.backSources"), onClick: toSources },
      secondary: {
        label: t("textStart.wholeFile"),
        onClick: () => {
          setPicks([]);
          toSources();
        },
      },
      next: { step: t("textStart.nextSources"), what, onClick: toSources },
    });
  }

  function paintChips(): void {
    const rs = ctx.journey.sources ?? [];
    const checked = rs.filter((r) => r.checked);
    const i = checked.findIndex((r) => r.assetId === assetId);
    const prev = i > 0 ? checked[i - 1] : undefined;
    ctx.setChips(
      [
        { title: t("textStart.chipStrongest"), prompt: t("textStart.chipStrongest") },
        ...(prev ? [{ title: t("textStart.chipRepeats", { name: assetName(ctx, prev.assetId) }), prompt: t("textStart.chipRepeats", { name: assetName(ctx, prev.assetId) }) }] : []),
        { title: t("textStart.chipSummarise"), prompt: t("textStart.chipSummarise") },
      ],
      "sources",
    );
  }

  // ---- play from a word (the file itself, whether it is on the timeline or not)
  const key = `pas:${assetId}`;
  function playFrom(sec: number): void {
    if (ctx.playback.playing()) ctx.playback.pause();
    if (player.key !== key) player.toggle(key, assetUrl(ctx, assetId), name);
    player.audio.currentTime = sec;
    if (player.audio.paused) void player.audio.play().catch(() => {});
  }
  const offPlayer = player.on(() => {
    if (!view || !doc || player.key !== key) return;
    const tt = player.audio.currentTime;
    const k = doc.tokens.find((x) => x.kind === "word" && tt >= x.srcStart && tt < x.srcEnd);
    view.setPlayhead(k?.key ?? null);
  });

  // ---- the text (or the transcription first)
  function paintText(): void {
    if (destroyed) return;
    const s = ctx.scripts().get(assetId);
    if (!s) return void showTranscribing();
    card?.destroy();
    card = null;
    const d = assetDoc(ctx.store.project, ctx.store.media ?? {}, ctx.scripts(), assetId);
    if (d === doc) return;
    doc = d;
    const opts = {
      doc: d,
      marks: marksOf(d),
      fileHeaders: false,
      onRange: (keys: string[]) => {
        const toks = keys.map((k) => d.tokens.find((x) => x.key === k)).filter((x) => !!x && x.kind !== "pause");
        if (!toks.length) return;
        setPicks([...picks(), pickOf(toks[0]!, toks[toks.length - 1]!, len())]);
      },
      onMark: (id: string) => {
        const i = Number(id.slice(1));
        const ps = picks();
        if (i >= 0 && i < ps.length) setPicks(ps.filter((_, n) => n !== i));
      },
      onWord: (k: string) => {
        const tok = d.tokens.find((x) => x.key === k);
        if (tok) playFrom(tok.srcStart);
      },
    };
    if (!view) {
      textBox.replaceChildren();
      view = new ScriptView(textBox, opts);
    } else view.update(opts);
    paintMarks();
  }

  let started = false;
  /** The busy card (pattern 2) in place of the text. */
  function ensureCard(): BusyCard {
    if (card) return card;
    const c = busyCard({
      title: t("textStart.transcribingFile", { name }),
      progress: null,
      onCancel: () => {
        void cancelTranscription(assetId);
        if (direct && alone) toEditor(ctx, alone);
        else toSources();
      },
    });
    card = c;
    textBox.replaceChildren(c.el);
    return c;
  }
  async function showTranscribing(): Promise<void> {
    // Transcribed already, the bundle still loading in the shell: it shows in a moment.
    if (transcribedSet(ctx).has(assetId)) return;
    const st = fileState(assetId, new Set(ctx.scripts().keys()));
    // A job of this file is running (started by S1's next, here or elsewhere): its card. With none (never
    // asked for, cancelled or failed before), the file is transcribed now, right here.
    const job = st.kind === "running" || st.kind === "tidying" || st.kind === "queue";
    if (!job && !started) return begin(false);
    const c = ensureCard();
    if (st.kind === "failed") c.fail({ reason: st.reason, retry: () => void begin(true) });
    else if (st.kind === "canceled") c.fail({ reason: t("textAi.canceled"), retry: () => void begin(true) });
    else c.update({ progress: st.kind === "running" ? st.fraction : st.kind === "tidying" ? 1 : null });
  }
  async function begin(again: boolean): Promise<void> {
    if (started && !again) return;
    started = true;
    ensureCard();
    let engines;
    try {
      engines = await api.transcribeEngines();
    } catch {
      engines = null;
    }
    if (destroyed) return;
    let engine = engines ? preferredEngine(engines) : null;
    if (!engine && engines) {
      // No engine ready: the engine cards in place, as everywhere else.
      card?.destroy();
      card = null;
      const at = h("div", { class: "tsa-pas-engine" });
      textBox.replaceChildren(at);
      engine = await chooseEngine(at, engines, { message: ctx.message, onSettingsClosed: () => !destroyed && void begin(true) });
      if (!engine || destroyed) return;
    }
    await startTranscriptions([assetId], { engine: engine ?? undefined, language: transcribeLanguage() || undefined });
    if (!destroyed) void showTranscribing();
  }

  ctx.onEvent((e) => {
    if (!noteEvent(e)) return;
    if (!ctx.scripts().has(assetId)) void showTranscribing();
  });
  const offDoc = watchDoc(ctx, () => {
    paintText();
    paintChips();
  });

  paintFooter();
  paintChips();
  paintMarks();
  void loadJobs().then(() => paintText());
  return () => {
    destroyed = true;
    offDoc();
    offPlayer();
    if (player.key === key) player.stop();
    if (suggestJob) void api.textAiCancel(suggestJob).catch(() => {});
    suggesting?.reset();
    card?.destroy();
    view?.destroy();
    root.remove();
  };
}

export const passagesScreen: TextScreenModule = { id: "passages", mount };
registerTextScreen(passagesScreen);
