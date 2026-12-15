/**
 * S2 Cuts: how much to cut (docs/TEXT-JOURNEY.md, section 5). Package P9.
 *
 * Five level cards (always opening on Manual), "hide the jumps", instructions for the
 * AI, and the footer whose next button names the next step. Nothing is cut here.
 *
 * Also the pieces the three cut screens share (S2, S2b finding.ts, S2c review.ts):
 * the per-journey session (cuts found by an analysis, the summary's answer, the
 * review's switches), the scripts the review reads, the review's doc and how a
 * review is built and rebuilt.
 */
import type { CutSuggestion, TranscriptBundle } from "../../../../src/core/transcript.js";
import type { SourceInfo } from "../../../../src/core/timeline.js";
import type { Project } from "../../../../src/schema/project.js";
import { buildScript, PAUSE_MIN, type ScriptDoc, type ScriptSources, type ScriptToken } from "../../../../src/core/script.js";
import { lengthOf } from "../../../../src/core/edit.js";
import {
  LEVEL_KINDS,
  PAUSE_CUT_DEFAULT,
  levelSavings,
  recommendLevel,
  reviewCuts,
  type CutKind,
  type CutLevel,
  type JourneyState,
  type ReviewCut,
} from "../../../../src/core/text-journey.js";
import { getLocale, t, tn } from "../../../../src/i18n/index.js";
import type { ServerEvent } from "../../../../src/server/types.js";
import { api } from "../../api.js";
import type { EditorStore } from "../../state/store.js";
import { h } from "../dom.js";
import { inlineIcon } from "../icons.js";
import { fmtClock } from "../script-view.js";
import { registerTextScreen, setTextPrefs, textPrefs, type TextCtx, type TextScreenModule } from "../text-mode.js";
import { aloneBack, aloneOf, aloneParams, toEditor } from "./alone.js";

// ------------------------------------------------------------------ shared by S2, S2b, S2c

export type Level = Exclude<CutLevel, "manual">;

/** The six kinds in the order of 3.8 (switches, stages, marks). */
export const KINDS: CutKind[] = ["pausa", "hesitacao", "som", "repeticao", "erro", "fora"];

/** The kind's colour (3.8), as the CSS variable text-steps-b.css defines on every cut screen. */
export const kindColor = (k: CutKind): string => `var(--k-${k})`;

export function kindName(k: CutKind): string {
  switch (k) {
    case "pausa":
      return t("textCuts.kind.pausa");
    case "hesitacao":
      return t("textCuts.kind.hesitacao");
    case "som":
      return t("textCuts.kind.som");
    case "repeticao":
      return t("textCuts.kind.repeticao");
    case "erro":
      return t("textCuts.kind.erro");
    default:
      return t("textCuts.kind.fora");
  }
}

export function levelName(l: CutLevel): string {
  switch (l) {
    case "manual":
      return t("textCuts.level.manual");
    case "light":
      return t("textCuts.level.light");
    case "standard":
      return t("textCuts.level.standard");
    case "tight":
      return t("textCuts.level.tight");
    default:
      return t("textCuts.level.summary");
  }
}

/** "9 long pauses and 4 repeated lines" (the suggested badge's tooltip). */
function whyText(why: { kind: CutKind; count: number }[]): string {
  const parts = why.map(({ kind, count }) => {
    switch (kind) {
      case "pausa":
        return tn("textCuts.why.pausa", count);
      case "hesitacao":
        return tn("textCuts.why.hesitacao", count);
      case "som":
        return tn("textCuts.why.som", count);
      case "repeticao":
        return tn("textCuts.why.repeticao", count);
      case "erro":
        return tn("textCuts.why.erro", count);
      default:
        return tn("textCuts.why.fora", count);
    }
  });
  try {
    return new Intl.ListFormat(getLocale(), { type: "conjunction" }).format(parts);
  } catch {
    return parts.join(", ");
  }
}

/** The shortest pause the pause cut removes: the last value chosen anywhere (D1), else the default. */
export function pauseCut(): number {
  const v = textPrefs().pauseCut;
  return typeof v === "number" && v > 0 ? v : PAUSE_CUT_DEFAULT;
}

/**
 * A failed AI pass's reason in plain words (pattern 6): a lost connection reads "no connection
 * to the AI", a code in front of a message ("ECONNREFUSED: …") is dropped.
 */
export function plainAiReason(message: string | undefined): string {
  const m = (message ?? "").trim();
  if (!m) return t("textAi.aiError");
  if (/\b(ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH)\b|fetch failed|socket hang up/i.test(m)) return t("textCuts.noConnection");
  return m.replace(/^[A-Z][A-Z0-9_]{2,}:\s*/, "") || t("textAi.aiError");
}

/** −0:52 */
export const minus = (s: number): string => `−${fmtClock(Math.max(0, s))}`;

/**
 * What the three cut screens keep for one journey, in memory (lost on reload): the
 * bundles fetched when an analysis ended here, the cuts an analysis found so far
 * (W8: they stay in this session even when it is cancelled), the summary's answer,
 * the review's switches and the running "find cuts" job.
 */
export interface CutsSession {
  bundles: Map<string, TranscriptBundle>;
  partial: Map<string, CutSuggestion[]>;
  /** Files whose analysis is being redone (with instructions): their partial cuts replace the old ones while it runs. */
  fresh: Set<string>;
  /** The summary job's cuts as token keys (so they survive a doc built with other options). */
  summary: { keys: string[]; note?: string }[] | null;
  /** The level the review in `journey.review` was built for. */
  reviewLevel: Level | null;
  /** Kinds switched on in the review. */
  kinds: Set<CutKind> | null;
  /** The find-cuts job of finding.ts (typed there). */
  find: unknown;
}
const sessions = new WeakMap<JourneyState, CutsSession>();
export function cutsSession(j: JourneyState): CutsSession {
  let s = sessions.get(j);
  if (!s) {
    s = { bundles: new Map(), partial: new Map(), fresh: new Set(), summary: null, reviewLevel: null, kinds: null, find: null };
    sessions.set(j, s);
  }
  return s;
}

export function sourcesOf(store: EditorStore): Map<string, SourceInfo> {
  return new Map(Object.entries(store.media ?? {})) as Map<string, SourceInfo>;
}

/** Length of the edit, as the timeline counts it (the "10:52" of S2 and S2c). */
export function projectLength(store: EditorStore): number {
  const p = store.project;
  if (!p) return 0;
  let end = p.duration ?? 0;
  for (const c of p.clips) {
    try {
      end = Math.max(end, c.start + lengthOf(c, store.media ?? {}, p.assets));
    } catch {
      /* a clip whose media is not known yet */
    }
  }
  for (const s of p.subtitles?.items ?? []) end = Math.max(end, s.end);
  return end;
}

/** A file's name, as the text screens show it. */
export function assetLabel(p: Project, assetId: string): { name: string; type?: string } | undefined {
  const a = p.assets.find((x) => x.id === assetId);
  return a ? { name: a.name ?? a.path.split(/[\\/]/).pop() ?? a.id, type: a.type } : undefined;
}

/** The shell's cached bundles, with the ones fetched here when they are newer. */
export function analysedScripts(ctx: TextCtx): ScriptSources {
  const s = cutsSession(ctx.journey);
  const out: ScriptSources = new Map(ctx.scripts());
  for (const [id, b] of s.bundles) {
    const cur = out.get(id);
    const newer =
      !cur ||
      (cur.transcript.createdAt === b.transcript.createdAt && (b.analysis?.createdAt ?? "") > (cur.analysis?.createdAt ?? "")) ||
      (cur.transcript.createdAt ?? "") < (b.transcript.createdAt ?? "");
    if (newer) out.set(id, { transcript: b.transcript, analysis: b.analysis });
  }
  return out;
}

/** What the review reads: the analysed scripts, plus the cuts an analysis found so far where there is no full analysis (or it is being redone). */
export function reviewScripts(ctx: TextCtx): ScriptSources {
  const s = cutsSession(ctx.journey);
  const out = analysedScripts(ctx);
  for (const [id, cuts] of s.partial) {
    const cur = out.get(id);
    if (!cur) continue;
    if (!cur.analysis) out.set(id, { ...cur, analysis: { display: {}, cuts, createdAt: "" } });
    else if (s.fresh.has(id)) out.set(id, { ...cur, analysis: { ...cur.analysis, cuts } });
  }
  return out;
}

/** The review's doc: pause tokens exist only down to the doc's threshold, so it is built with one no larger than the review's. */
export function reviewDoc(ctx: TextCtx, scripts: ScriptSources, pauseMin: number): ScriptDoc {
  const p = ctx.store.project;
  if (!p) return { blocks: [], tokens: [], untranscribed: [] };
  return buildScript(p, sourcesOf(ctx.store), scripts, { pauseMin: Math.min(PAUSE_MIN, pauseMin) });
}

/** Played words of a doc sorted by time (for `tokenAt`), one list per doc. */
const timed = new WeakMap<ScriptDoc, ScriptToken[]>();
/** The played word or sound under the playhead (null between words). */
export function tokenAt(doc: ScriptDoc, time: number): ScriptToken | null {
  let list = timed.get(doc);
  if (!list) {
    list = doc.tokens.filter((k) => !k.cut && k.kind !== "pause").sort((a, b) => a.start - b.start);
    timed.set(doc, list);
  }
  let lo = 0;
  let hi = list.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const k = list[mid];
    if (time < k.start) hi = mid - 1;
    else if (time >= k.end) lo = mid + 1;
    else return k;
  }
  return null;
}

/** The transcribed files the edit plays, in reading order. */
export function editFiles(doc: ScriptDoc): string[] {
  const seen: string[] = [];
  for (const b of doc.blocks) if (!seen.includes(b.assetId)) seen.push(b.assetId);
  return seen;
}

/** The summary's ranges (token keys) as index ranges of `doc`. */
function summaryRanges(doc: ScriptDoc, ranges: { keys: string[]; note?: string }[]): { from: number; to: number; note?: string }[] {
  const pos = new Map(doc.tokens.map((k, i) => [k.key, i]));
  const out: { from: number; to: number; note?: string }[] = [];
  for (const r of ranges) {
    const at = r.keys.map((k) => pos.get(k)).filter((i): i is number => i !== undefined);
    if (!at.length) continue;
    out.push({ from: Math.min(...at), to: Math.max(...at), ...(r.note ? { note: r.note } : {}) });
  }
  return out;
}

/**
 * The cuts of the review of `level` on what plays now. With `prev`, each cut that was
 * already there keeps its on/off state (the person's switches and Keep choices); a new
 * one (a pause after the Pauses field changed) follows its kind's switch.
 */
export function buildReview(ctx: TextCtx, level: Level, prev: ReviewCut[] | null): { doc: ScriptDoc; scripts: ScriptSources; cuts: ReviewCut[] } {
  const s = cutsSession(ctx.journey);
  const pauseMin = pauseCut();
  const scripts = reviewScripts(ctx);
  const doc = reviewDoc(ctx, scripts, pauseMin);
  const summary = level === "summary" && s.summary ? summaryRanges(doc, s.summary) : undefined;
  let cuts = reviewCuts(doc, scripts, { level, pauseMin, ...(summary ? { summary } : {}) });
  const kinds = s.kinds;
  if (prev || kinds) {
    const was = new Map((prev ?? []).map((c) => [c.id, c.enabled]));
    cuts = cuts.map((c) => {
      const on = was.get(c.id);
      if (on !== undefined) return on === c.enabled ? c : { ...c, enabled: on };
      if (kinds) {
        const want = kinds.has(c.kind) && c.confident;
        return want === c.enabled ? c : { ...c, enabled: want };
      }
      return c;
    });
  }
  return { doc, scripts, cuts };
}

/** A fresh review of `level` (S2's next, or the find job's end): the switches start on the level's kinds. */
export function startReview(ctx: TextCtx, level: Level): ReviewCut[] {
  const s = cutsSession(ctx.journey);
  s.kinds = new Set(LEVEL_KINDS[level]);
  s.reviewLevel = level;
  const { cuts } = buildReview(ctx, level, null);
  ctx.journey.review = cuts;
  return cuts;
}

/** Transcribe jobs running now, by file (GET /api/jobs, then kept fresh by the job events). */
export class RunningJobs {
  readonly byAsset = new Map<string, { id: string; progress: number }>();
  constructor(private readonly changed: () => void) {}
  async load(): Promise<void> {
    try {
      const list = await api.jobs();
      this.byAsset.clear();
      for (const j of list) if (j.type === "transcribe" && j.assetId && (j.status === "queued" || j.status === "running")) this.byAsset.set(j.assetId, { id: j.id, progress: j.progress });
    } catch {
      /* the server is not reachable: nothing known to be running */
    }
    this.changed();
  }
  onEvent(e: ServerEvent): void {
    if (e.type !== "job" || e.job.type !== "transcribe" || !e.job.assetId) return;
    if (e.job.status === "queued" || e.job.status === "running") this.byAsset.set(e.job.assetId, { id: e.job.id, progress: e.job.progress });
    else this.byAsset.delete(e.job.assetId);
    this.changed();
  }
  has(assetId: string): boolean {
    return this.byAsset.has(assetId);
  }
}

/** A file's bundle fetched again (after its transcript changed), kept in the session. */
export async function refetchBundle(j: JourneyState, assetId: string): Promise<TranscriptBundle | null> {
  try {
    const b = await api.transcript(assetId);
    if (b) cutsSession(j).bundles.set(assetId, b);
    return b;
  } catch {
    return null;
  }
}

/** Every transcribed file of the edit has its AI pass done (and none is being transcribed or analysed). */
export function passReady(ctx: TextCtx, running: RunningJobs): boolean {
  const scripts = analysedScripts(ctx);
  const doc = buildScript(ctx.store.project, sourcesOf(ctx.store), scripts);
  if (doc.untranscribed.some((id) => running.has(id))) return false;
  return editFiles(doc).every((id) => !running.has(id) && !!scripts.get(id)?.analysis);
}

/** The pictures of the level cards: kept (blue) and cut (hatched) blocks, as in the prototype. */
const PICTURES: Record<Level, number[]> = {
  light: [8, 1, 9, 1, 7, 1, 8],
  standard: [7, 1, 5, 4, 6, 1, 7],
  tight: [6, 3, 4, 5, 5, 3, 4],
  summary: [3, 7, 4, 8, 3, 6, 2],
};

const LEVELS: CutLevel[] = ["manual", "light", "standard", "tight", "summary"];

function levelDesc(l: CutLevel): string {
  switch (l) {
    case "manual":
      return t("textCuts.desc.manual");
    case "light":
      return t("textCuts.desc.light");
    case "standard":
      return t("textCuts.desc.standard");
    case "tight":
      return t("textCuts.desc.tight");
    default:
      return t("textCuts.desc.summary");
  }
}

/** The fixed assistant chips of S2. */
const chips = () => [t("textCuts.chip.recommend"), t("textCuts.chip.howMuch"), t("textCuts.chip.summarise")].map((x) => ({ title: x, prompt: x }));

// ------------------------------------------------------------------ S2

export const cutsScreen: TextScreenModule = {
  id: "cuts",
  mount(host, ctx, params) {
    const j = ctx.journey;
    // Opened alone (More actions): no step bar, "Back to the text", and the steps after it stay alone.
    const alone = aloneOf(params);
    // The step always opens on Manual: the level is not remembered between visits ("Fit a length" opens on Summary).
    j.level = LEVELS.find((lv) => lv === alone?.level) ?? "manual";
    j.pauseMin = pauseCut();
    const store = ctx.store;
    const offs: (() => void)[] = [];
    const running = new RunningJobs(() => paint());

    ctx.setStep(alone ? null : 2);
    ctx.setChips(chips(), "cuts");
    // W8: cuts found earlier in this session stay on the suggestions row.
    ctx.timeline.setRows(["suggestions", "words", "speech", "captions"]);

    const length = h("strong", {}, "");
    const head = h(
      "div",
      { class: "tc-head" },
      h("div", { class: "tc-titles" }, h("h1", { class: "tc-title" }, t("textCuts.title")), h("p", { class: "tc-sub" }, t("textCuts.sub"))),
      h("span", { class: "tc-length" }, `${t("textCuts.currentLength")} `, length),
    );

    const group = h("div", { class: "tc-levels", role: "radiogroup", "aria-label": t("textCuts.title") });
    const cards = new Map<CutLevel, { el: HTMLElement; desc: HTMLElement; badge: HTMLElement }>();
    const target = h("input", { type: "text", inputmode: "numeric", class: "tc-target", "data-act": "cut-target", "aria-label": t("textCuts.target"), value: `${j.targetSeconds} s` }) as HTMLInputElement;
    target.addEventListener("focus", () => choose("summary"));
    target.addEventListener("click", (e) => e.stopPropagation());
    target.addEventListener("keydown", (e) => e.stopPropagation());
    target.addEventListener("change", () => {
      const n = Math.round(Number.parseFloat(target.value.replace(",", ".")));
      if (Number.isFinite(n) && n >= 5) {
        j.targetSeconds = Math.min(n, 24 * 3600);
        setTextPrefs({ summaryTarget: j.targetSeconds });
      }
      target.value = `${j.targetSeconds} s`;
      paint();
    });
    for (const lv of LEVELS) {
      const pic =
        lv === "manual"
          ? h("div", { class: "tc-pic manual", "aria-hidden": "true" }, inlineIcon("razor", 26))
          : h("div", { class: "tc-pic", "aria-hidden": "true" }, ...PICTURES[lv].map((w, i) => h("span", { class: i % 2 ? "cut" : "kept", style: `flex: ${w}` })));
      const check = h("span", { class: "tc-check" }, inlineIcon("check", 16));
      // The star, not the spark: the spark is only for the assistant (rule 9, 9.3 X6).
      const badge = h("span", { class: "tc-badge", hidden: true }, inlineIcon("star", 10), h("span", {}, t("textCuts.suggested")));
      const desc = h("div", { class: "tc-desc" }, levelDesc(lv));
      const el = h(
        "div",
        { class: "tc-level", role: "radio", tabindex: "-1", "data-act": "cut-level", "data-level": lv, "aria-checked": "false" },
        pic,
        h("div", { class: "tc-name" }, h("span", {}, levelName(lv)), check),
        desc,
        h("div", { class: "tc-badge-row" }, badge),
        lv === "summary" ? h("label", { class: "tc-in" }, t("textCuts.in"), target) : null,
      );
      el.addEventListener("click", () => choose(lv));
      el.addEventListener("keydown", (e) => {
        const i = LEVELS.indexOf(lv);
        if (e.key === " " || e.key === "Enter") {
          e.preventDefault();
          choose(lv);
        } else if (e.key === "ArrowRight" || e.key === "ArrowDown" || e.key === "ArrowLeft" || e.key === "ArrowUp") {
          e.preventDefault();
          const d = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : -1;
          const nx = LEVELS[(i + d + LEVELS.length) % LEVELS.length];
          choose(nx);
          cards.get(nx)?.el.focus();
        }
      });
      cards.set(lv, { el, desc, badge });
      group.append(el);
    }

    const zoom = h("input", { type: "checkbox", "data-act": "cut-zoom" }) as HTMLInputElement;
    zoom.checked = j.jumpZoom;
    zoom.addEventListener("change", () => {
      j.jumpZoom = zoom.checked;
      setTextPrefs({ jumpZoom: zoom.checked });
    });
    const zoomRow = h("label", { class: "tc-zoom" }, zoom, inlineIcon("zoomIn", 16), h("span", {}, t("textCuts.zoom")));
    const instr = h("input", { type: "text", class: "tc-instr", "data-act": "cut-instructions", value: j.instructions }) as HTMLInputElement;
    instr.addEventListener("input", () => (j.instructions = instr.value));
    const instrRow = h("label", { class: "tc-instr-row" }, h("span", {}, t("textCuts.instructions")), instr);
    const options = h("div", { class: "tc-options" }, zoomRow, instrRow);

    host.append(h("div", { class: "tc-screen tc-cuts" }, head, group, options));

    /**
     * The summary's length must be shorter than the video: a target at or past its length
     * (the 60 s default on a short video) asks for nothing and the summary would cut nothing.
     * It starts at about half the video then (whole 5 s), which the person can change.
     */
    function fitTarget(): void {
      const len = projectLength(store);
      if (len > 10 && j.targetSeconds >= len - 1) {
        j.targetSeconds = Math.max(5, Math.round(len / 2 / 5) * 5);
        target.value = `${j.targetSeconds} s`;
      }
    }
    const targetTooLong = () => j.targetSeconds >= projectLength(store) - 0.5;

    function choose(lv: CutLevel): void {
      if (j.level === lv) return;
      j.level = lv;
      if (lv === "summary") fitTarget();
      paint();
    }

    function paint(): void {
      if (!store.project) return;
      length.textContent = fmtClock(projectLength(store));
      const ready = passReady(ctx, running);
      let savings: Partial<Record<Level, number>> = {};
      let rec: ReturnType<typeof recommendLevel> | null = null;
      if (ready) {
        const scripts = analysedScripts(ctx);
        const doc = reviewDoc(ctx, scripts, j.pauseMin);
        if (doc.tokens.length) {
          savings = { light: levelSavings(doc, scripts, "light", j.pauseMin), standard: levelSavings(doc, scripts, "standard", j.pauseMin), tight: levelSavings(doc, scripts, "tight", j.pauseMin) };
          rec = recommendLevel(doc, scripts, j.pauseMin);
        }
      }
      for (const [lv, c] of cards) {
        const on = j.level === lv;
        c.el.setAttribute("aria-checked", String(on));
        c.el.tabIndex = on ? 0 : -1;
        c.el.classList.toggle("on", on);
        const s = lv === "manual" || lv === "summary" ? undefined : savings[lv];
        c.desc.textContent = s !== undefined ? `${levelDesc(lv)} · ${minus(s)}` : levelDesc(lv);
        const suggested = !!rec && rec.level === lv;
        c.badge.hidden = !suggested;
        if (suggested && rec) c.badge.dataset.tip = whyText(rec.why);
        else delete c.badge.dataset.tip;
      }
      const manual = j.level === "manual";
      target.classList.toggle("bad", j.level === "summary" && targetTooLong());
      options.classList.toggle("off", manual);
      zoom.disabled = manual;
      instr.disabled = manual;
      ctx.setFooter({
        back: alone ? aloneBack(ctx, alone) : { label: t("textShell.back"), onClick: () => ctx.go(running.byAsset.size ? "transcribing" : "sources") },
        next: manual
          ? alone
            ? { step: t("textCuts.editor"), what: t("textCuts.noAuto"), onClick: () => toEditor(ctx, alone) }
            : { step: t("textShell.step3"), what: t("textCuts.noAuto"), onClick: () => ctx.go("editor") }
          : j.level === "summary" && targetTooLong()
            ? { step: t("textCuts.reviewCuts"), what: t("textCuts.aiLooks"), disabled: true, tip: t("textCuts.targetTooLong", { length: fmtClock(projectLength(store)) }), onClick: next }
            : { step: t("textCuts.reviewCuts"), what: t("textCuts.aiLooks"), onClick: next },
      });
    }

    function next(): void {
      const lv = j.level;
      if (lv === "manual") return;
      // Ready and nothing to ask: the review opens straight away, no loading screen.
      if (lv !== "summary" && !j.instructions.trim() && passReady(ctx, running)) {
        startReview(ctx, lv);
        if (alone) toEditor(ctx, alone);
        else ctx.go("editor");
      } else ctx.go("finding", alone ? aloneParams(alone) : undefined);
    }

    offs.push(store.on((reason) => (reason === "project" || reason === "media") && paint()));
    ctx.onEvent((e) => {
      running.onEvent(e);
      if (e.type === "transcript" && !e.partial) void refetchBundle(j, e.assetId).then(() => paint());
    });
    if (j.level === "summary") fitTarget();
    paint();
    void running.load();
    return () => {
      for (const off of offs) off();
    };
  },
};

registerTextScreen(cutsScreen);
