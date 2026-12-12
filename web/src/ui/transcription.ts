/**
 * Transcription screen: a side-by-side "diff" of what was said (verbatim,
 * with the cuts struck through) and the clean text that stays. The person
 * toggles Claude's suggested cuts, the long-pause rule and their own cuts,
 * listens to passages in a small preview and inserts the video on the
 * timeline already cut (`insertTranscribed`, one undo step).
 *
 * The choices of each asset (toggled cuts, manual cuts, pause rule, captions)
 * are kept in localStorage: `project.editor` has a fixed schema.
 */
import { iconButton, inlineIcon } from "./icons.js";
import { frameSize, type Project, type SubtitleStyle } from "../../../src/schema/project.js";
import { SubtitleLayer } from "../engine/subtitles.js";
import { captionStyleControls } from "./caption-style.js";
import {
  cleanText,
  insertTranscribed,
  replaceTranscribed,
  keptRanges,
  pauseCuts,
  type CutReason,
  type CutSuggestion,
  type KeptRange,
  type Transcript,
  type TranscriptBundle,
  type TranscriptWord,
} from "../../../src/core/transcript.js";
import type { JobSummary } from "../../../src/server/types.js";
import { api } from "../api.js";
import type { EditorStore } from "../state/store.js";
import { fmtDuration, h } from "./dom.js";
import { openSettings } from "./settings.js";
import { fmtNumber, t, tn } from "../../../src/i18n/index.js";

export interface TranscriptionEnv {
  /** Timeline playhead (where the video is inserted). */
  time(): number;
  /** Pauses the main preview while the screen plays audio. */
  pauseMain(): void;
  message(text: string, kind?: "error" | "warn" | "info"): void;
}

const REASON_LABEL: Record<CutReason, string> = {
  erro: t("transcription.reason.erro"),
  repeticao: t("transcription.reason.repeticao"),
  hesitacao: t("transcription.reason.hesitacao"),
  som: t("transcription.reason.som"),
  pausa: t("transcription.reason.pausa"),
  fora: t("transcription.reason.fora"),
  outro: t("transcription.reason.outro"),
};

const PAUSE_PRESETS = [1, 2, 3, 5, 10];
const PAUSE_MIN = 0.3;
/** Gaps at least this long get a "⏸" marker even when the pause rule does not cut them. */
const PAUSE_MARK = 0.7;

/** What the person chose for one asset (localStorage). */
interface Choices {
  /** Analysis these overrides refer to (cut ids change with each analysis). */
  analysisAt?: string;
  /** Cut id → enabled, for cuts the person toggled. */
  overrides: Record<string, boolean>;
  manual: CutSuggestion[];
  pauseOn: boolean;
  pauseMin: number;
  captions: boolean;
  /** Caption look chosen here (over the project's subtitle style). */
  style?: Partial<SubtitleStyle>;
}

const DEFAULT_CHOICES: Choices = { overrides: {}, manual: [], pauseOn: true, pauseMin: 5, captions: true };

type SideTab = "cortes" | "legenda" | "claude";

/** "3,2 s" */
function fmtS(tt: number): string {
  return `${fmtNumber(tt, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} s`;
}

/** Lines of the diff: word id ranges split at sentence ends, long gaps and speaker changes. */
function segmentLines(tt: Transcript, display: Record<number, string>): { from: number; to: number }[] {
  const lines: { from: number; to: number }[] = [];
  const w = tt.words;
  let from = 0;
  for (let i = 0; i < w.length; i++) {
    const text = display[w[i].id] || w[i].text;
    const next = w[i + 1];
    const end =
      !next ||
      // Sentence end: punctuation followed by a capital ("é... é," is a hesitation, not an end).
      (/[.!?…]["”»)]?$/.test(text) && /^["“«(]?\p{Lu}/u.test(display[next.id] || next.text)) ||
      next.start - w[i].end >= 1.2 ||
      (next.speaker !== undefined && next.speaker !== w[i].speaker) ||
      i - from >= 40;
    if (end) {
      lines.push({ from, to: i });
      from = i + 1;
    }
  }
  return lines;
}

export class TranscriptionScreen {
  private dlg: HTMLDialogElement | null = null;
  private assetId = "";
  private bundle: TranscriptBundle | null = null;
  private choices: Choices = { ...DEFAULT_CHOICES };
  /** Transcribe/analyze job running per asset (JobSummary has no asset id: we keep the ones we started). */
  private jobs = new Map<string, JobSummary>();
  private lines: { from: number; to: number }[] = [];
  /** Selected word range for a manual cut. */
  private sel: { anchor: number; focus: number } | null = null;
  private dragging = false;
  private dragMoved = false;
  /** Playing only the kept ranges ("Ouvir resultado"). */
  private resultPlay: KeptRange[] | null = null;
  /** "Edit transcript": the transcription insert being replaced. */
  private replace: string | null = null;
  private tab: SideTab = "cortes";
  /** What the cut would put on the timeline (at 0): pieces and captions, for the preview. */
  private preview: Project | null = null;
  private previewKey = "";

  // Parts of the dialog.
  private body = h("div", { class: "tr-main" });
  private video = h("video", { class: "tr-video", preload: "auto", playsInline: true });
  private stage = h("div", { class: "tr-stage-box" });
  private layer = new SubtitleLayer(this.stage);
  private clock = h("span", { class: "tr-clock" });
  private sideBody = h("div", { class: "tr-side-body" });
  private tabs = h("div", { class: "tr-tabs", role: "tablist" });
  private grid = h("div", { class: "tr-grid", tabIndex: -1 });
  private counters = h("div", { class: "tr-counters" });
  private strip = h("div", { class: "tr-strip", hidden: true });
  private cutSelBtn = h("button", { class: "btn sm btn-ico", disabled: true, "data-tip": t("transcription.cutTip"), "data-key": "X ou Delete" }, inlineIcon("razor", 13), t("transcription.cutSel"));
  private pauseOn = h("input", { type: "checkbox" });
  private pauseMin = h("input", { type: "number", min: String(PAUSE_MIN), step: "0.1", class: "tr-pause-n" });
  private pausePresets = h("div", { class: "seg tr-presets" });
  private captions = h("input", { type: "checkbox" });
  private instructions = h("textarea", { rows: 3, placeholder: t("transcription.askPlaceholder"), spellcheck: true });
  private approve = h("button", { class: "btn primary" }, t("transcription.approve"));
  private title = h("h2", {});

  constructor(
    private readonly store: EditorStore,
    private readonly env: TranscriptionEnv,
  ) {
    this.video.addEventListener("timeupdate", () => this.onVideoTime());
    this.video.addEventListener("pause", () => (this.resultPlay = null));
    // timeupdate is ~4 Hz: follow playback per frame (jumps between kept ranges, word highlight).
    this.video.addEventListener("play", () => {
      const tick = () => {
        if (this.video.paused) return;
        this.onVideoTime();
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    this.grid.addEventListener("mousedown", (e) => this.onMouseDown(e));
    this.grid.addEventListener("mouseover", (e) => this.onMouseOver(e));
    window.addEventListener("mouseup", () => this.onMouseUp());
    this.cutSelBtn.onclick = () => this.cutSelection();
    this.pauseOn.onchange = () => this.change({ pauseOn: this.pauseOn.checked });
    this.pauseMin.onchange = () => {
      const v = Number(this.pauseMin.value.replace(",", "."));
      if (!Number.isFinite(v)) return this.syncControls();
      this.change({ pauseMin: Math.max(PAUSE_MIN, Math.round(v * 10) / 10), pauseOn: true });
    };
    for (const p of PAUSE_PRESETS) {
      this.pausePresets.append(h("button", { "data-pause": String(p), onclick: () => this.change({ pauseMin: p, pauseOn: true }) }, `${p} s`));
    }
    this.captions.onchange = () => {
      this.change({ captions: this.captions.checked });
      this.renderTabs();
    };
    this.approve.onclick = () => this.insert();
    this.stage.prepend(this.video);
    new ResizeObserver(() => this.layoutStage()).observe(this.stage);
  }

  get isOpen(): boolean {
    return !!this.dlg?.open;
  }

  /**
   * Opens the screen of an asset: shows its transcript, or starts transcribing it.
   * `replace`: the transcription insert on the timeline to redo ("Edit transcript").
   */
  async open(assetId: string, o: { replace?: string } = {}): Promise<void> {
    this.close();
    this.assetId = assetId;
    this.replace = o.replace ?? null;
    this.preview = null;
    this.previewKey = "";
    this.bundle = null;
    this.sel = null;
    this.choices = this.loadChoices();
    this.env.pauseMain();
    this.build();
    const running = this.jobs.get(assetId);
    if (running && (running.status === "running" || running.status === "queued")) return this.showJob(running);
    this.showLoading();
    try {
      const b = await api.transcript(assetId);
      if (this.assetId !== assetId || !this.isOpen) return;
      if (b) this.setBundle(b);
      else await this.start(false);
    } catch (e) {
      this.showError((e as Error).message);
    }
  }

  close(): void {
    this.dlg?.close();
  }

  /** Job events (fed by main.ts). */
  onJob(job: JobSummary): void {
    if (job.type !== "transcribe") return;
    for (const [assetId, j] of this.jobs) {
      if (j.id !== job.id) continue;
      this.jobs.set(assetId, job);
      if (assetId === this.assetId && this.isOpen) this.showJob(job);
    }
  }

  /** A transcript changed on the server (ServerEvent "transcript"). */
  onTranscript(assetId: string): void {
    if (assetId !== this.assetId || !this.isOpen) return;
    const job = this.jobs.get(assetId);
    if (job && (job.status === "running" || job.status === "queued") && !this.bundle) return;
    void this.reload();
  }

  /** Keyboard shortcuts of the screen (dispatched from main.ts). Returns true when handled. */
  handleKey(e: KeyboardEvent): boolean {
    if (!this.isOpen) return false;
    const el = e.target as HTMLElement;
    if (el.closest("input, textarea, select")) return false;
    const k = e.key;
    if ((k === "x" || k === "X" || k === "Delete" || k === "Backspace") && !e.ctrlKey && !e.metaKey && this.sel) {
      this.cutSelection();
    } else if (k === " " && !e.ctrlKey && !e.metaKey) {
      if (this.video.paused) void this.video.play().catch(() => {});
      else this.video.pause();
    } else if (k === "Escape" && this.sel) {
      this.sel = null;
      this.renderDiff();
    } else return false;
    e.preventDefault();
    return true;
  }

  // ------------------------------------------------------------ data

  private storageKey(): string {
    return `chrisCut.transcricao:${this.store.snapshot?.file ?? ""}:${this.assetId}`;
  }

  private loadChoices(): Choices {
    try {
      const raw = localStorage.getItem(this.storageKey());
      // The caption look always starts from the project's (it may have changed on the timeline
      // since): only what is picked in this visit changes it.
      if (raw) return { ...DEFAULT_CHOICES, ...(JSON.parse(raw) as Partial<Choices>), style: undefined };
    } catch {
      /* ignore broken entries */
    }
    return structuredClone(DEFAULT_CHOICES);
  }

  private saveChoices(): void {
    localStorage.setItem(this.storageKey(), JSON.stringify(this.choices));
  }

  private change(patch: Partial<Choices>): void {
    this.choices = { ...this.choices, ...patch };
    this.saveChoices();
    this.syncControls();
    this.renderDiff();
  }

  private setBundle(b: TranscriptBundle): void {
    this.bundle = b;
    const at = b.analysis?.createdAt;
    if (this.choices.analysisAt !== at) {
      // New analysis: its cut ids mean other things; manual cuts and settings stay.
      this.choices = { ...this.choices, analysisAt: at, overrides: {} };
      this.saveChoices();
    }
    this.lines = segmentLines(b.transcript, b.analysis?.display ?? {});
    const m = this.store.media[this.assetId];
    if (m) {
      const sep = m.url.includes("?") ? "&" : "?";
      const src = `${m.url}${sep}variant=${m.kind === "video" && m.proxyReady ? "proxy" : "original"}`;
      if (this.video.getAttribute("src") !== src) this.video.src = src;
    }
    this.showReady();
  }

  private async reload(): Promise<void> {
    try {
      const b = await api.transcript(this.assetId);
      if (b && this.isOpen) this.setBundle(b);
    } catch (e) {
      this.env.message((e as Error).message, "error");
    }
  }

  /** Every cut, with the person's toggles applied. */
  private cuts(): CutSuggestion[] {
    const b = this.bundle;
    if (!b) return [];
    const c = this.choices;
    const out: CutSuggestion[] = [...(b.analysis?.cuts ?? [])];
    if (c.pauseOn) out.push(...pauseCuts(b.transcript, Math.max(PAUSE_MIN, c.pauseMin)));
    const overridden = out.map((x) => (x.id in c.overrides ? { ...x, enabled: c.overrides[x.id] } : x));
    return [...overridden, ...c.manual];
  }

  /** Pause cuts are passed in `cuts` (with the person's toggles), so the rule itself is off here. */
  private options() {
    return { pauseMin: null };
  }

  private toggle(cut: CutSuggestion): void {
    if (cut.id.startsWith("m")) {
      this.change({ manual: this.choices.manual.filter((m) => m.id !== cut.id) });
    } else {
      this.change({ overrides: { ...this.choices.overrides, [cut.id]: !cut.enabled } });
    }
  }

  private cutSelection(): void {
    const b = this.bundle;
    if (!b || !this.sel) return;
    const from = Math.min(this.sel.anchor, this.sel.focus);
    const to = Math.max(this.sel.anchor, this.sel.focus);
    const w = b.transcript.words;
    const taken = new Set(this.choices.manual.map((m) => m.id));
    let n = 1;
    while (taken.has(`m${n}`)) n++;
    const cut: CutSuggestion = { id: `m${n}`, reason: "outro", from, to, start: w[from].start, end: w[to].end, note: t("transcription.manualCut"), enabled: true };
    this.sel = null;
    this.change({ manual: [...this.choices.manual, cut] });
  }

  private async start(force: boolean): Promise<void> {
    try {
      const s = await api.settings();
      if (!s.elevenLabsKeys?.length) return this.showNoKeys();
      this.showLoading(t("transcription.starting"));
      const job = await api.transcribe(this.assetId, { force });
      this.jobs.set(this.assetId, job);
      if (this.isOpen) this.showJob(job);
    } catch (e) {
      this.showError((e as Error).message);
    }
  }

  private async reanalyze(): Promise<void> {
    try {
      const job = await api.analyzeTranscript(this.assetId, this.instructions.value.trim());
      this.jobs.set(this.assetId, job);
      this.showJob(job);
    } catch (e) {
      this.env.message((e as Error).message, "error");
    }
  }

  /** The caption look: the project's style with what was chosen here. */
  private captionStyle(): SubtitleStyle {
    const base = this.store.project.subtitles.style;
    const st = { ...base, ...(this.choices.style ?? {}) };
    // A transcription is made to be animated: start from "Destaque" when the project has none.
    if (base.animation === "none" && !this.choices.style?.animation) st.animation = "palavra";
    return st;
  }

  /** What this visit changes in the project's caption look. */
  private stylePatch(): Partial<SubtitleStyle> {
    const full = this.captionStyle();
    const base = this.store.project.subtitles.style;
    return Object.fromEntries(Object.entries(full).filter(([k, v]) => base[k as keyof SubtitleStyle] !== v)) as Partial<SubtitleStyle>;
  }

  private insertArgs() {
    const b = this.bundle!;
    return {
      assetId: this.assetId,
      transcript: b.transcript,
      analysis: b.analysis,
      cuts: this.cuts(),
      options: this.options(),
      captions: this.choices.captions,
      // Only what was picked here: the rest of the project's style (e.g. a size set on the timeline) stays.
      style: this.choices.captions ? this.stylePatch() : undefined,
    };
  }

  private insert(): void {
    const b = this.bundle;
    if (!b) return;
    const args = this.insertArgs();
    const kept = keptRanges(b.transcript, args.cuts, args.options);
    let next;
    try {
      next = this.replace
        ? replaceTranscribed(this.store.project, this.replace, args)
        : insertTranscribed(this.store.project, { ...args, at: this.env.time() });
    } catch (e) {
      this.env.message(t("transcription.insertError", { message: (e as Error).message }), "error");
      return;
    }
    if (!this.store.apply(next)) {
      this.env.message(t("transcription.insertError2", { message: this.store.saveError }), "error");
      return;
    }
    const total = kept.reduce((s, r) => s + r.end - r.start, 0);
    const replaced = !!this.replace;
    this.close();
    this.env.message(
      t(replaced ? "transcription.updated" : "transcription.inserted", {
        parts: tn("transcription.parts", kept.length),
        duration: fmtDuration(total),
        captions: this.choices.captions ? t("transcription.withCaption") : "",
      }),
      "info",
    );
  }

  /** Rebuilds what the preview shows (the cut as it would land on the timeline, with its captions). */
  private refreshPreview(): void {
    const b = this.bundle;
    if (!b) return;
    const args = this.insertArgs();
    const key = JSON.stringify([args.cuts, args.captions, args.style, this.store.project.format]);
    if (key === this.previewKey) return;
    this.previewKey = key;
    const empty = structuredClone(this.store.project);
    empty.clips = [];
    empty.tracks = [];
    empty.subtitles.items = [];
    empty.subtitles.hidden = false;
    delete empty.duration;
    try {
      this.preview = insertTranscribed(empty, { ...args, at: 0 });
    } catch {
      this.preview = empty;
    }
    if (!args.captions) this.preview.subtitles.items = [];
    this.layer.setProject(this.preview);
    this.layoutStage();
    this.onVideoTime();
  }

  /** Fits the subtitle layer over the video frame of the preview. */
  private layoutStage(): void {
    const r = this.stage.getBoundingClientRect();
    if (r.width > 0) this.layer.layout(r.width, r.height);
  }

  /** Timeline time (of the cut, from 0) of a source time, or null inside a removed part. */
  private cutTime(tt: number): number | null {
    const c = this.preview?.clips.find((c) => tt >= c.in - 1e-3 && tt < (c.out ?? Infinity));
    return c ? c.start + (tt - c.in) : null;
  }

  // ------------------------------------------------------------ views

  private build(): void {
    const name = this.store.project.assets.find((a) => a.id === this.assetId)?.name ?? this.assetId;
    this.title.textContent = t("transcription.title", { name: name });
    this.syncControls();
    const dlg = h(
      "dialog",
      { class: "transcricao" },
      h("header", {}, this.title, h("span", { class: "spacer" }), iconButton("close", t("common.close"), () => this.close(), { cls: "flat", key: "Esc" })),
      this.body,
    );
    dlg.addEventListener("close", () => {
      this.video.pause();
      this.resultPlay = null;
      dlg.remove();
      if (this.dlg === dlg) this.dlg = null;
    });
    this.dlg = dlg;
    document.body.appendChild(dlg);
    dlg.showModal();
  }

  private center(...children: (Node | string)[]): void {
    this.body.replaceChildren(h("div", { class: "tr-center" }, ...children));
  }

  private showLoading(text = t("common.loading")): void {
    this.center(h("p", { class: "hint" }, text));
  }

  private showError(text: string): void {
    this.center(
      h("p", { class: "tr-error" }, text),
      h(
        "div",
        { class: "row" },
        h("button", { class: "btn sm", onclick: () => void this.start(false) }, t("common.tryAgain")),
        h("button", { class: "btn sm", onclick: () => this.openKeys() }, t("transcription.elKeys")),
      ),
    );
  }

  private showNoKeys(): void {
    this.center(
      h("p", {}, t("transcription.needKey")),
      h("p", { class: "hint" }, t("transcription.needKey2")),
      h("div", { class: "row" }, h("button", { class: "btn primary", onclick: () => this.openKeys() }, t("transcription.openSettings"))),
    );
  }

  private openKeys(): void {
    const assetId = this.assetId;
    this.close();
    void openSettings(this.env.message, undefined, { section: "transcricao" }).then(() => {
      // Reopen the screen when settings close, so the person can try again.
      const dlg = document.querySelector<HTMLDialogElement>("dialog.settings");
      dlg?.addEventListener("close", () => void this.open(assetId), { once: true });
    });
  }

  private showJob(job: JobSummary): void {
    const pct = Math.round(job.progress * 100);
    const running = job.status === "running" || job.status === "queued";
    if (this.bundle) {
      // Re-analysis (or re-transcription) over a screen that already has a transcript.
      this.strip.hidden = !running && job.status !== "error";
      this.strip.className = `tr-strip ${job.status}`;
      this.strip.replaceChildren(
        running
          ? h("span", {}, `${job.stage ?? t("transcription.queued")}… ${pct}%`)
          : h("span", {}, job.status === "error" ? t("common.errorMsg", { error: job.error ?? "falhou" }) : ""),
        running ? h("div", { class: "bar-bg" }, h("div", { class: "bar-fg", style: { width: `${pct}%` } })) : "",
        running
          ? h("button", { class: "btn sm", onclick: () => void api.cancel(job.id) }, t("common.cancel"))
          : iconButton("close", t("common.close"), () => (this.strip.hidden = true), { cls: "sm flat" }),
      );
      if (job.status === "done") void this.reload();
      return;
    }
    if (running) {
      this.center(
        h("p", { class: "tr-stage" }, job.stage ?? t("transcription.queued")),
        h("div", { class: "bar-bg tr-bar" }, h("div", { class: "bar-fg", style: { width: `${pct}%` } })),
        h("p", { class: "hint" }, t("transcription.progress", { pct: pct })),
        h("button", { class: "btn sm", onclick: () => void api.cancel(job.id) }, t("common.cancel")),
      );
    } else if (job.status === "error") {
      this.showError(job.error ?? t("transcription.failed"));
    } else if (job.status === "canceled") {
      this.center(h("p", {}, t("transcription.canceled")), h("button", { class: "btn sm", onclick: () => void this.start(false) }, t("library.transcribe")));
    } else if (job.status === "done") {
      void this.reload();
    }
  }

  private syncControls(): void {
    const c = this.choices;
    this.pauseOn.checked = c.pauseOn;
    this.pauseMin.value = String(c.pauseMin);
    this.pauseMin.disabled = !c.pauseOn;
    for (const b of this.pausePresets.querySelectorAll<HTMLButtonElement>("button")) {
      b.classList.toggle("on", c.pauseOn && Number(b.dataset.pause) === c.pauseMin);
      b.disabled = !c.pauseOn;
    }
    this.captions.checked = c.captions;
  }

  private showReady(): void {
    const b = this.bundle!;
    const frame = frameSize(this.store.project);
    this.stage.style.aspectRatio = `${frame.width} / ${frame.height}`;
    this.stage.classList.toggle("portrait", frame.height > frame.width);
    const preview = h(
      "div",
      { class: "tr-preview" },
      this.stage,
      h(
        "div",
        { class: "tr-transport" },
        iconButton("play", t("transcription.listenTip"), () => this.playResult(), { cls: "sm primary tr-play-result", key: t("shortcuts.keySpace") }),
        iconButton("pause", t("transcription.pause"), () => this.video.pause(), { cls: "sm flat" }),
        this.clock,
        h("span", { class: "spacer" }),
        this.counters,
      ),
    );
    const side = h("aside", { class: "tr-side" }, preview, this.tabs, this.sideBody);
    const foot = h(
      "footer",
      { class: "tr-foot" },
      h("span", { class: "hint" }, this.replace ? t("transcription.replaceHint") : t("transcription.insertHint")),
      h("span", { class: "spacer" }),
      h("button", { class: "btn", onclick: () => this.close() }, t("common.close")),
      this.approve,
    );
    this.approve.textContent = this.replace ? t("transcription.update") : t("transcription.approve");
    this.strip.hidden = true;
    this.body.replaceChildren(this.strip, h("div", { class: "tr-work" }, this.grid, side), foot);
    this.syncControls();
    this.renderTabs();
    this.renderDiff();
  }

  private renderTabs(): void {
    const label: Record<SideTab, string> = { cortes: t("transcription.tabCuts"), legenda: t("transcription.tabCaption"), claude: "Claude" };
    this.tabs.replaceChildren(
      ...(Object.keys(label) as SideTab[]).map((tt) =>
        h(
          "button",
          { class: `tr-tab${this.tab === tt ? " on" : ""}`, role: "tab", "data-tab": tt, "aria-selected": String(this.tab === tt), onclick: () => ((this.tab = tt), this.renderTabs()) },
          label[tt],
        ),
      ),
    );
    this.sideBody.replaceChildren(...this.tabBody());
  }

  private tabBody(): HTMLElement[] {
    const b = this.bundle!;
    const a = b.analysis;
    if (this.tab === "cortes") {
      return [
        h(
          "div",
          { class: "tr-pause" },
          h("label", { class: "toggle" }, this.pauseOn, t("transcription.pausesOver")),
          h("span", { class: "tr-pause-in" }, this.pauseMin, "s"),
        ),
        this.pausePresets,
        h("div", { class: "row" }, this.cutSelBtn),
        h("p", { class: "hint" }, t("transcription.help")),
      ];
    }
    if (this.tab === "legenda") {
      return [
        h("label", { class: "toggle tr-cap-on" }, this.captions, t("transcription.makeCaption")),
        this.choices.captions
          ? captionStyleControls(
              this.captionStyle(),
              (patch) => {
                this.change({ style: { ...(this.choices.style ?? {}), ...patch } });
                this.renderTabs();
              },
              { frame: frameSize(this.store.project), message: (m) => this.env.message(m, "info") },
            )
          : h("p", { class: "hint" }, t("transcription.noCaption")),
      ];
    }
    const summary = b.analysisError
      ? h("p", { class: "tr-warn" }, t("transcription.analysisFailed", { error: b.analysisError }))
      : a?.summary
        ? h("p", { class: "tr-summary" }, a.summary)
        : h("p", { class: "hint" }, t("transcription.noAnalysis"));
    return [
      summary,
      this.instructions,
      h("button", { class: "btn sm primary", onclick: () => void this.reanalyze() }, a ? t("transcription.askAdjust") : t("transcription.analyze")),
      h("p", { class: "hint" }, t("transcription.askHint")),
      h("div", { class: "tr-more" },
        h("button", { class: "btn sm", onclick: () => void navigator.clipboard.writeText(cleanText(b.transcript, b.analysis, this.cuts())).then(() => this.env.message(t("transcription.copied"), "info")) }, t("transcription.copy")),
        h(
          "button",
          {
            class: "btn sm",
            onclick: () => {
              if (confirm(t("transcription.redoConfirm"))) {
                this.bundle = null;
                void this.start(true);
              }
            },
          },
          t("transcription.redo"),
        ),
      ),
    ];
  }

  /** Draws both panes (one grid: lines stay aligned and scroll together). */
  private renderDiff(): void {
    const b = this.bundle;
    if (!b || !this.dlg) return;
    const tt = b.transcript;
    const w = tt.words;
    const cuts = this.cuts();
    const wordCuts = cuts.filter((c) => c.reason !== "pausa");
    // Word id → the cut that owns it (enabled cuts win over disabled ones).
    const owner = new Map<number, CutSuggestion>();
    for (const c of [...wordCuts.filter((c) => !c.enabled), ...wordCuts.filter((c) => c.enabled)])
      for (let i = c.from; i <= c.to; i++) owner.set(i, c);
    const pauseAfter = new Map<number, CutSuggestion>();
    let leading: CutSuggestion | undefined;
    for (const c of cuts) {
      if (c.reason !== "pausa") continue;
      if (w.length && c.end <= w[0].start + 0.01) leading = c;
      else pauseAfter.set(c.from, c);
    }
    const selFrom = this.sel ? Math.min(this.sel.anchor, this.sel.focus) : -1;
    const selTo = this.sel ? Math.max(this.sel.anchor, this.sel.focus) : -2;

    const pauseMark = (gap: number, cut: CutSuggestion | undefined) =>
      h(
        "span",
        {
          class: `tr-pause-mark${cut ? (cut.enabled ? " cut on" : " cut off") : ""}`,
          "data-cut": cut?.id,
          title: cut ? (cut.enabled ? t("transcription.pauseCut") : t("transcription.pauseKept")) : t("transcription.pauseLabel"),
        },
        inlineIcon("pause", 11),
        fmtS(gap),
      );

    const rows: HTMLElement[] = [h("div", { class: "tr-h" }), h("div", { class: "tr-h" }, t("transcription.said")), h("div", { class: "tr-h" }, t("transcription.final"))];
    for (const [li, line] of this.lines.entries()) {
      const left = h("div", { class: "tr-said" });
      if (li === 0 && w.length && (leading || w[0].start >= PAUSE_MARK)) left.append(pauseMark(leading ? leading.end - leading.start : w[0].start, leading), " ");
      let open: { cut: CutSuggestion; el: HTMLElement } | null = null;
      for (let i = line.from; i <= line.to; i++) {
        const word = w[i];
        const cut = owner.get(word.id);
        if (open && open.cut !== cut) open = null;
        if (cut && !open) {
          const manual = cut.id.startsWith("m");
          const el: HTMLSpanElement = h(
            "span",
            {
              class: `tr-cut ${cut.enabled ? "on" : "off"}${manual ? " manual" : ""}`,
              "data-cut": cut.id,
              title: `${REASON_LABEL[cut.reason]}${cut.note ? `: ${cut.note}` : ""}\n${manual ? t("transcription.removeCut") : cut.enabled ? t("transcription.keepWords") : t("transcription.cutClick")}`,
            },
            h("span", { class: `tr-chip r-${cut.reason}` }, REASON_LABEL[cut.reason], manual ? inlineIcon("close", 11) : ""),
          );
          left.append(el);
          open = { cut, el };
        }
        const span = h(
          "span",
          {
            class: `tr-w${word.type === "event" ? " ev" : ""}${i >= selFrom && i <= selTo ? " sel" : ""}`,
            "data-w": String(word.id),
          },
          word.text,
        );
        (open ? open.el : left).append(span, " ");
        const next = w[i + 1];
        const gap = next ? next.start - word.end : tt.duration - word.end;
        const pc = pauseAfter.get(word.id);
        if (pc || gap >= PAUSE_MARK) {
          open = null;
          left.append(pauseMark(pc ? Math.max(gap, pc.end - pc.start) : gap, pc), " ");
        }
      }
      // Clean text of this line: cleanText with everything outside it cut away.
      const outside: CutSuggestion[] = [];
      if (line.from > 0) outside.push({ id: "_a", reason: "outro", from: 0, to: line.from - 1, start: 0, end: w[line.from - 1].end, enabled: true });
      if (line.to < w.length - 1)
        outside.push({ id: "_b", reason: "outro", from: line.to + 1, to: w.length - 1, start: w[line.to + 1].start, end: tt.duration, enabled: true });
      const text = cleanText(tt, b.analysis, [...cuts, ...outside]).trim();
      const start = w[line.from]?.start ?? 0;
      rows.push(
        h("button", { class: "tr-time", "data-t": String(start), title: t("transcription.listenLine") }, fmtDuration(start)),
        left,
        h("div", { class: `tr-final${text ? "" : " empty"}` }, text || "—"),
      );
    }
    const scroll = this.grid.scrollTop;
    this.grid.replaceChildren(...rows);
    this.grid.scrollTop = scroll;

    // Counters.
    const kept = keptRanges(tt, cuts, this.options());
    const final = kept.reduce((s, r) => s + r.end - r.start, 0);
    const on = cuts.filter((c) => c.enabled);
    const pauses = on.filter((c) => c.reason === "pausa").length;
    this.counters.replaceChildren(
      h("b", {}, `${fmtDuration(tt.duration)} → ${fmtDuration(final)}`),
      h("span", { class: "hint", title: pauses ? tn("transcription.pauseCuts", pauses) : "" }, ` · ${tn("transcription.cuts", on.length)}`),
    );
    this.cutSelBtn.disabled = !this.sel;
    this.refreshPreview();
    this.onVideoTime();
  }

  // ------------------------------------------------------------ mouse

  private wordAt(e: Event): number | null {
    const el = (e.target as HTMLElement).closest<HTMLElement>("[data-w]");
    return el ? Number(el.dataset.w) : null;
  }

  private cutById(id: string): CutSuggestion | undefined {
    return this.cuts().find((c) => c.id === id);
  }

  private onMouseDown(e: MouseEvent): void {
    if (e.button !== 0) return;
    // Keys (X, Space) must reach the screen, not a control focused before.
    this.grid.focus({ preventScroll: true });
    const target = e.target as HTMLElement;
    const time = target.closest<HTMLElement>("[data-t]");
    if (time) return this.playFrom(Number(time.dataset.t));
    const cutEl = target.closest<HTMLElement>("[data-cut]");
    const id = this.wordAt(e);
    // A click on a cut (its chip or its words, unless extending a selection) toggles it.
    if (cutEl && !e.shiftKey) {
      e.preventDefault();
      const cut = this.cutById(cutEl.dataset.cut!);
      if (cut) {
        this.sel = null;
        this.toggle(cut);
        this.seekTo(cut.start - 0.5);
      }
      return;
    }
    if (id === null) {
      if (this.sel) {
        this.sel = null;
        this.renderDiff();
      }
      return;
    }
    e.preventDefault();
    if (e.shiftKey && this.sel) {
      this.sel = { ...this.sel, focus: id };
      this.renderDiff();
      return;
    }
    this.sel = { anchor: id, focus: id };
    this.dragging = true;
    this.dragMoved = false;
  }

  private onMouseOver(e: MouseEvent): void {
    if (!this.dragging || !this.sel) return;
    const id = this.wordAt(e);
    if (id === null || id === this.sel.focus) return;
    this.sel = { ...this.sel, focus: id };
    this.dragMoved = true;
    this.renderDiff();
  }

  private onMouseUp(): void {
    if (!this.dragging) return;
    this.dragging = false;
    const b = this.bundle;
    if (!this.dragMoved && this.sel && b) {
      // A plain click: listen from this word, and keep it as the anchor for Shift + click.
      const w = b.transcript.words[this.sel.anchor];
      this.renderDiff();
      if (w) this.playFrom(w.start);
      return;
    }
    this.renderDiff();
  }

  // ------------------------------------------------------------ preview

  private seekTo(tt: number): void {
    this.resultPlay = null;
    this.video.pause();
    this.video.currentTime = Math.max(0, tt);
  }

  private playFrom(tt: number): void {
    this.resultPlay = null;
    this.env.pauseMain();
    this.video.currentTime = Math.max(0, tt - 0.05);
    void this.video.play().catch(() => {});
  }

  private playResult(): void {
    const b = this.bundle;
    if (!b) return;
    const ranges = keptRanges(b.transcript, this.cuts(), this.options());
    if (!ranges.length) return;
    this.env.pauseMain();
    // Start from the range under the current time when the preview is inside one.
    const now = this.video.currentTime;
    const i = Math.max(0, ranges.findIndex((r) => r.end > now + 0.05));
    const rest = ranges.slice(i);
    this.video.currentTime = Math.max(rest[0].start, Math.min(now, rest[0].end - 0.05));
    if (now < rest[0].start) this.video.currentTime = rest[0].start;
    void this.video.play().then(() => (this.resultPlay = rest), () => {});
  }

  private onVideoTime(): void {
    const tt = this.video.currentTime;
    if (this.resultPlay?.length) {
      const r = this.resultPlay[0];
      if (tt >= r.end - 0.02) {
        this.resultPlay.shift();
        const next = this.resultPlay[0];
        if (next) this.video.currentTime = next.start;
        else this.video.pause();
      }
    }
    // The cut's own clock and its captions, at this point of the video.
    const ct = this.cutTime(tt);
    this.layer.update(ct ?? -1);
    this.stage.classList.toggle("removed", ct === null && !!this.preview?.clips.length);
    this.clock.textContent = ct === null ? "trecho cortado" : fmtDuration(ct);
    // Highlight the word being heard.
    const b = this.bundle;
    if (!b || !this.dlg) return;
    this.grid.querySelector(".tr-w.now")?.classList.remove("now");
    if (this.video.paused && !this.video.currentTime) return;
    const w = findWord(b.transcript.words, tt);
    if (w) this.grid.querySelector(`[data-w="${w.id}"]`)?.classList.add("now");
  }
}

/** The word being spoken at t (binary search). */
function findWord(words: TranscriptWord[], tt: number): TranscriptWord | undefined {
  let lo = 0;
  let hi = words.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (words[mid].end < tt) lo = mid + 1;
    else if (words[mid].start > tt) hi = mid - 1;
    else return words[mid];
  }
  return undefined;
}
