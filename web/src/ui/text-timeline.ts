/**
 * The compact timeline at the bottom of Text mode (docs/TEXT-JOURNEY.md, 3.9): play
 * and all-tracks buttons, the time, and the rows suggestions / clips / words /
 * speech / captions, the whole duration always fitting the width, with the playhead,
 * the text's selection and the scan dimming of the AI steps.
 *
 * Everything is placed in percent of the duration, so a resize needs no repaint
 * (only the waveform is drawn again when the width changes a lot). The words row
 * draws one block per sentence, never one per word: an hour of speech (about 9 000
 * words) is a few hundred blocks.
 */
import type { CutKind, JourneyState, ReviewCut, SourceRow } from "../../../src/core/text-journey.js";
import type { ScriptDoc, ScriptSources, ScriptToken } from "../../../src/core/script.js";
import { lengthOf, speedOf } from "../../../src/core/edit.js";
import type { Clip, Project } from "../../../src/schema/project.js";
import { t } from "../../../src/i18n/index.js";
import type { EditorStore } from "../state/store.js";
import { h } from "./dom.js";
import { iconButton, setIcon } from "./icons.js";
import { waveformElement } from "./waveform.js";

export type TextTimelineRow = "suggestions" | "clips" | "words" | "speech" | "captions";

/** What the shell gives the compact timeline. */
export interface TextTimelineEnv {
  time(): number;
  seek(t: number): void;
  /** Play / pause (Space). */
  toggle(): void;
  /** Swaps the compact rows for the full timeline (all tracks) and back. */
  fullTimeline: { show(on: boolean): void };
  /** The data the rows draw, kept by the shell: the script doc of the project now, the cached transcripts, the journey (pending cuts in `review`, the Sources draft in `sources`). */
  doc(): ScriptDoc;
  scripts(): ScriptSources;
  journey(): JourneyState;
  /** Whether the preview is playing (play / pause icon). Optional: without it the icon follows the playhead's moves. */
  playing?(): boolean;
}

/** Rows in the order they are drawn. */
const ROW_ORDER: TextTimelineRow[] = ["suggestions", "clips", "words", "speech", "captions"];
const DEFAULT_ROWS: TextTimelineRow[] = ["suggestions", "words", "speech", "captions"];
/** The small label on the left of each row. */
const ROW_LABEL = {
  suggestions: () => t("textTimeline.suggestions"),
  clips: () => t("textTimeline.clips"),
  words: () => t("textTimeline.words"),
  speech: () => t("textTimeline.speech"),
  captions: () => t("textTimeline.captions"),
} satisfies Record<TextTimelineRow, () => string>;
/** At most this many words of a sentence go in its block (the rest would be clipped anyway). */
const LABEL_WORDS = 10;
/** A sentence ends on these. */
const SENTENCE_END = /[.!?…。！？]["'”’)\]]*$/;
/** Height of the speech row's waveform (px). */
const WAVE_H = 26;
/** How often the journey's pending cuts and Sources draft are checked while the rows show (ms). */
const WATCH_MS = 300;

const pct = (x: number) => `${(Math.max(0, Math.min(1, x)) * 100).toFixed(4)}%`;
/** 00:41 (minutes and seconds; minutes go past 59). */
function mmss(tt: number): string {
  const s = Math.max(0, Math.floor(tt + 1e-6));
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}
/** "outro" is shown as "fora" (3.8). */
const kindOf = (k: string): CutKind => (k === "outro" ? "fora" : (k as CutKind));

/** A file of the clips row: its number, name, length and whether it is still to be added. */
interface ClipBlock {
  n: number;
  name: string;
  length: number;
  fresh: boolean;
}

export class TextTimeline {
  private readonly root = h("div", { class: "tt", role: "group", "aria-label": t("textTimeline.label") });
  private readonly playBtn: HTMLButtonElement;
  private readonly tracksBtn: HTMLButtonElement;
  private readonly timeEl = h("span", { class: "tt-time" }, "00:00 / 00:00");
  private readonly rowsEl = h("div", { class: "tt-rows" });
  private readonly over = h("div", { class: "tt-over", "aria-hidden": "true" });
  private readonly selEl = h("span", { class: "tt-sel", hidden: true });
  private readonly scanEl = h("span", { class: "tt-scan", hidden: true });
  private readonly scanLine = h("span", { class: "tt-scan-line", hidden: true });
  private readonly head = h("span", { class: "tt-head" }, h("span", { class: "tt-knob" }));

  private rows: TextTimelineRow[] = DEFAULT_ROWS;
  /** Seconds the width stands for. */
  private span = 1;
  /** Seconds of the edit (the time's second half). */
  private length = 0;
  private now = 0;
  private sel: [number, number] | null = null;
  private scan: number | null = null;
  /** A render was skipped while hidden: done when it shows. */
  private dirty = true;
  private waveWidth = 0;
  private journeyKey = "";
  private watch = 0;
  /** Without env.playing: the playhead moved forward a moment ago. */
  private ticking = false;
  private tickTimer = 0;
  private dragging = false;

  constructor(
    private readonly host: HTMLElement,
    private readonly store: EditorStore,
    private readonly env: TextTimelineEnv,
  ) {
    this.playBtn = iconButton("play", t("textTimeline.play"), () => {
      this.env.toggle();
      this.paintPlay();
    }, { cls: "tt-btn", data: { act: "tt-play" } });
    this.tracksBtn = iconButton("tracks", t("textTimeline.tracks"), () => {
      const on = !this.fullOn();
      this.env.fullTimeline.show(on);
      this.paintTracks();
    }, { cls: "tt-btn", data: { act: "tt-tracks" } });
    this.tracksBtn.setAttribute("aria-pressed", "false");
    this.over.append(this.selEl, this.scanEl, this.scanLine, this.head);
    this.root.append(h("div", { class: "tt-ctrl" }, this.playBtn, this.tracksBtn, this.timeEl), this.rowsEl);
    this.host.append(this.root);

    // Click or drag anywhere on the rows moves the playhead.
    this.rowsEl.addEventListener("pointerdown", (e) => this.onDown(e));
    this.rowsEl.addEventListener("pointermove", (e) => this.dragging && this.seekAt(e.clientX));
    const up = (e: PointerEvent) => {
      if (!this.dragging) return;
      this.dragging = false;
      this.rowsEl.classList.remove("dragging");
      if (this.rowsEl.hasPointerCapture(e.pointerId)) this.rowsEl.releasePointerCapture(e.pointerId);
    };
    this.rowsEl.addEventListener("pointerup", up);
    this.rowsEl.addEventListener("pointercancel", up);

    // Shown again (Text mode entered) or resized: draw what was skipped; the waveform at the new width.
    if (typeof ResizeObserver !== "undefined") {
      new ResizeObserver(() => {
        if (!this.visible()) return;
        if (this.dirty) this.render();
        else if (this.waveWidth && Math.abs(this.laneWidth() - this.waveWidth) > this.waveWidth * 0.25) this.render();
      }).observe(this.host);
    }
  }

  setRows(rows: TextTimelineRow[]): void {
    this.rows = ROW_ORDER.filter((r) => rows.includes(r));
    this.render();
  }

  /** "All tracks": the shell shows the full timeline under the controls row; the rows hide meanwhile. */
  showRows(on: boolean): void {
    this.rowsEl.hidden = !on;
    this.root.classList.toggle("rows-off", !on);
    if (on && this.dirty) this.render();
  }

  /** While the AI or the transcription works: how far it got (0..1), the rest dimmed; null = none. */
  setScan(fraction: number | null): void {
    this.scan = fraction === null || !Number.isFinite(fraction) ? null : Math.max(0, Math.min(1, fraction));
    this.checkJourney();
    this.paintScan();
  }

  /** The text's selection, in timeline seconds. */
  setSelection(a: number, b: number): void {
    const lo = Math.min(a, b);
    const hi = Math.max(a, b);
    this.sel = hi > lo ? [lo, hi] : null;
    this.paintSelection();
  }

  clearSelection(): void {
    this.sel = null;
    this.paintSelection();
  }

  setTime(tt: number): void {
    if (!this.dragging && !this.env.playing && tt > this.now && tt - this.now < 1) {
      // Without env.playing: a steady forward move of the playhead is playback.
      this.ticking = true;
      clearTimeout(this.tickTimer);
      this.tickTimer = window.setTimeout(() => ((this.ticking = false), this.paintPlay()), 300);
    }
    this.now = Math.max(0, tt);
    if (this.dirty && this.visible()) this.render();
    this.paintHead();
    this.paintPlay();
    this.paintTracks();
  }

  render(): void {
    if (!this.visible()) {
      // Text mode is closed: draw when it shows (the ResizeObserver or the next setTime).
      this.dirty = true;
      return;
    }
    this.dirty = false;
    const p = this.store.project;
    const j = this.journeySafe();
    this.journeyKey = journeyKey(j);
    this.length = p ? projectLength(p, this.store) : 0;
    const clips = this.rows.includes("clips") && p ? this.clipBlocks(p, j) : [];
    this.span = Math.max(1, this.length, clips.reduce((s, c) => s + c.length, 0));
    const doc = this.docSafe();

    const out: HTMLElement[] = [];
    for (const row of this.rows) {
      const lane = h("div", { class: "tt-lane" });
      let has = false;
      if (row === "suggestions") has = this.suggestions(lane, doc, j);
      else if (row === "clips") has = this.clipsRow(lane, clips);
      else if (row === "words") has = this.words(lane, doc, j);
      else if (row === "speech") has = !!p && this.speech(lane, p, j);
      else if (row === "captions") has = !!p && this.captions(lane, p);
      if (!has) continue;
      out.push(h("div", { class: `tt-row tt-row-${row}`, "data-row": row }, h("span", { class: "tt-label" }, ROW_LABEL[row]()), lane));
    }
    this.rowsEl.replaceChildren(...out, this.over);
    this.rowsEl.hidden = !out.length;
    this.paintHead();
    this.paintSelection();
    this.paintScan();
    this.paintPlay();
    this.paintTracks();
    this.startWatch();
  }

  // ------------------------------------------------------------ rows

  /** One tick per pending cut, at its first played word, in its kind's colour. */
  private suggestions(lane: HTMLElement, doc: ScriptDoc, j: JourneyState | null): boolean {
    const cuts = j?.review ?? [];
    if (!cuts.length) return false;
    const played = playedByKey(doc);
    const frag = document.createDocumentFragment();
    for (const c of cuts) {
      const at = firstPlayed(c, played);
      if (!at) continue;
      const tick = h("span", { class: `tt-tick k-${kindOf(c.kind)}${c.enabled ? "" : " off"}`, "data-cut": c.id });
      tick.style.left = pct(at.start / this.span);
      frag.append(tick);
    }
    lane.append(frag);
    return lane.childNodes.length > 0;
  }

  /** One block per source file of the edit (the Sources draft when there is one), in order. */
  private clipsRow(lane: HTMLElement, blocks: ClipBlock[]): boolean {
    if (!blocks.length) return false;
    let at = 0;
    for (const b of blocks) {
      const el = h("span", { class: `tt-blk tt-clip${b.fresh ? " fresh" : ""}` }, `${b.n} · ${b.name}${b.fresh ? ` · ${t("textTimeline.new")}` : ""}`);
      el.style.left = pct(at / this.span);
      el.style.width = pct(b.length / this.span);
      lane.append(el);
      at += b.length;
    }
    return true;
  }

  private clipBlocks(p: Project, j: JourneyState | null): ClipBlock[] {
    const media = this.store.media ?? {};
    const name = (id: string) => {
      const a = p.assets.find((x) => x.id === id);
      return a?.name ?? a?.path.split(/[\\/]/).pop() ?? id;
    };
    const draft: SourceRow[] | null = j?.sources ?? null;
    // Seconds each file plays on the timeline now: with a draft, any audible file (the person may check a music bed); without, the files of the text.
    const onTl = new Map<string, number>();
    for (const c of draft ? this.audibleClips(p) : this.speechClips(p, null)) onTl.set(c.asset, (onTl.get(c.asset) ?? 0) + clipLength(c, p, this.store));
    if (draft) {
      const out: ClipBlock[] = [];
      for (const r of draft) {
        if (!r.checked) continue;
        const picks = r.picks?.length ? r.picks.reduce((s, x) => s + Math.max(0, x.to - x.from), 0) : 0;
        const length = picks || (r.onTimeline ? (onTl.get(r.assetId) ?? r.duration) : (media[r.assetId]?.duration ?? r.duration));
        out.push({ n: out.length + 1, name: name(r.assetId), length: Math.max(0, length), fresh: !r.onTimeline });
      }
      return out.filter((b) => b.length > 0);
    }
    return [...onTl].map(([id, length], i) => ({ n: i + 1, name: name(id), length, fresh: false })).filter((b) => b.length > 0);
  }

  /**
   * One grey block per sentence; a cut already made is an orange tick between two
   * blocks; a pending (enabled) cut of the review is a hatched block, its text struck
   * through, outlined in its kind's colour.
   */
  private words(lane: HTMLElement, doc: ScriptDoc, j: JourneyState | null): boolean {
    const pending = new Map<string, ReviewCut>();
    for (const c of j?.review ?? []) if (c.enabled) for (const k of c.keys) pending.set(k, c);
    const frag = document.createDocumentFragment();
    let run: { start: number; end: number; words: string[]; cut: ReviewCut | null } | null = null;
    let cutBefore = false;
    let lastEnd = 0;
    let n = 0;
    const flush = () => {
      if (!run) return;
      const r = run;
      run = null;
      if (r.end <= r.start && !r.words.length) return;
      const el = h("span", { class: `tt-blk tt-sent${r.cut ? ` pend k-${kindOf(r.cut.kind)}` : ""}` }, r.words.join(" "));
      if (r.cut) el.dataset.cut = r.cut.id;
      el.style.left = pct(r.start / this.span);
      el.style.width = pct(Math.max(0, r.end - r.start) / this.span);
      frag.append(el);
      n++;
    };
    const tick = (at: number) => {
      const el = h("span", { class: "tt-made" });
      el.style.left = pct(at / this.span);
      frag.append(el);
      n++;
    };
    for (const b of doc.blocks) {
      flush();
      for (const tok of b.tokens) {
        if (tok.cut) {
          if (!cutBefore) flush();
          cutBefore = true;
          continue;
        }
        if (cutBefore) {
          tick(tok.start);
          cutBefore = false;
        }
        lastEnd = tok.end;
        const cut = pending.get(tok.key) ?? null;
        if (tok.kind === "pause" && !cut) {
          // A pause ends the sentence; its silence is the gap between two blocks.
          flush();
          continue;
        }
        if (run && run.cut !== cut) flush();
        if (!run) run = { start: tok.start, end: tok.end, words: [], cut };
        run.end = Math.max(run.end, tok.end);
        if (tok.kind !== "pause" && tok.text && run.words.length < LABEL_WORDS) run.words.push(tok.kind === "event" ? `(${tok.text})` : tok.text);
        if (!cut && tok.kind === "word" && SENTENCE_END.test(tok.text)) flush();
      }
    }
    flush();
    if (cutBefore && n) tick(lastEnd);
    lane.append(frag);
    return n > 0;
  }

  /** The waveform of the speech clips, each where it plays. */
  private speech(lane: HTMLElement, p: Project, j: JourneyState | null): boolean {
    const clips = this.speechClips(p, j);
    if (!clips.length) return false;
    const width = this.laneWidth();
    this.waveWidth = width;
    const media = this.store.media ?? {};
    for (const c of clips) {
      const len = clipLength(c, p, this.store);
      const box = h("span", { class: "tt-wave", "data-wave": c.id });
      box.style.left = pct(c.start / this.span);
      box.style.width = pct(len / this.span);
      const m = media[c.asset];
      const a = p.assets.find((x) => x.id === c.asset);
      const w = Math.max(2, Math.round((len / this.span) * width));
      const svg = waveformElement(c.asset, `${a?.path}|${m?.duration}|${(m as { url?: string } | undefined)?.url ?? ""}`, c.in, len * speedOf(c, p.assets), w, WAVE_H, c.audio.volume, () => this.render());
      if (svg) box.append(svg);
      lane.append(box);
    }
    return true;
  }

  /** One block per caption with its text. */
  private captions(lane: HTMLElement, p: Project): boolean {
    const items = p.subtitles?.items ?? [];
    if (!items.length) return false;
    const frag = document.createDocumentFragment();
    for (const s of items) {
      const el = h("span", { class: "tt-blk tt-cap" }, s.text.replace(/\n/g, " "));
      el.style.left = pct(s.start / this.span);
      el.style.width = pct(Math.max(0, s.end - s.start) / this.span);
      frag.append(el);
    }
    lane.append(frag);
    return true;
  }

  /** Clips of a file with sound, audible (track and clip not muted), in timeline order. */
  private audibleClips(p: Project): Clip[] {
    const media = this.store.media ?? {};
    const muted = new Set(p.tracks.filter((tr) => tr.muted).map((tr) => tr.id));
    return p.clips
      .filter((c) => {
        const m = media[c.asset];
        return !!m?.hasAudio && m.kind !== "image" && !muted.has(c.track) && !c.audio.muted && clipLength(c, p, this.store) > 0;
      })
      .sort((a, b) => a.start - b.start);
  }

  /**
   * The audible clips of what goes into the text (W12, spec 9.2): videos with sound and
   * audio files already transcribed (an untranscribed audio file is most often a music
   * bed). While the Sources step shows (the clips row with a draft), the files checked
   * in the draft instead.
   */
  private speechClips(p: Project, j: JourneyState | null): Clip[] {
    const audible = this.audibleClips(p);
    const draft = this.rows.includes("clips") ? j?.sources : null;
    if (draft) {
      const checked = new Set(draft.filter((r) => r.checked).map((r) => r.assetId));
      return audible.filter((c) => checked.has(c.asset));
    }
    const media = this.store.media ?? {};
    const scripts = this.scriptsSafe();
    return audible.filter((c) => {
      const kind = media[c.asset]?.kind ?? p.assets.find((a) => a.id === c.asset)?.type;
      return kind === "video" || scripts.has(c.asset);
    });
  }

  // ------------------------------------------------------------ overlays

  private paintHead(): void {
    this.head.style.left = pct(this.now / this.span);
    this.timeEl.textContent = `${mmss(this.now)} / ${mmss(this.length)}`;
  }

  private paintSelection(): void {
    const s = this.sel;
    this.selEl.hidden = !s;
    if (!s) return;
    this.selEl.style.left = pct(s[0] / this.span);
    this.selEl.style.width = pct((Math.min(s[1], this.span) - Math.min(s[0], this.span)) / this.span);
  }

  private paintScan(): void {
    const f = this.scan;
    this.scanEl.hidden = this.scanLine.hidden = f === null;
    if (f === null) return;
    // A fraction of the edit, which may be shorter than the width (the Sources draft).
    this.scanEl.style.left = this.scanLine.style.left = pct(this.length > 0 ? (f * this.length) / this.span : f);
  }

  private paintPlay(): void {
    const playing = this.env.playing ? this.env.playing() : this.ticking;
    setIcon(this.playBtn, playing ? "pause" : "play");
  }

  private paintTracks(): void {
    const on = this.fullOn();
    this.tracksBtn.setAttribute("aria-pressed", String(on));
    this.tracksBtn.classList.toggle("on", on);
  }

  // ------------------------------------------------------------ seeking

  private onDown(e: PointerEvent): void {
    if (e.button !== 0) return;
    e.preventDefault();
    this.dragging = true;
    this.rowsEl.classList.add("dragging");
    this.rowsEl.setPointerCapture(e.pointerId);
    this.seekAt(e.clientX);
  }

  private seekAt(clientX: number): void {
    const r = this.over.getBoundingClientRect();
    if (r.width <= 0) return;
    const f = Math.max(0, Math.min(1, (clientX - r.left) / r.width));
    const tt = Math.min(f * this.span, Math.max(0, this.length));
    this.now = tt;
    this.paintHead();
    this.env.seek(tt);
  }

  // ------------------------------------------------------------ helpers

  private visible(): boolean {
    return this.host.isConnected && this.host.getClientRects().length > 0;
  }

  /** The all-tracks view is on (the shell marks it on the body). */
  private fullOn(): boolean {
    return document.body.classList.contains("tm-full-tl");
  }

  private laneWidth(): number {
    return Math.round(this.over.getBoundingClientRect().width || Math.max(0, this.host.clientWidth - 112));
  }

  private docSafe(): ScriptDoc {
    try {
      return this.env.doc();
    } catch {
      return { blocks: [], tokens: [], untranscribed: [] };
    }
  }

  private scriptsSafe(): ScriptSources {
    try {
      return this.env.scripts();
    } catch {
      return new Map();
    }
  }

  private journeySafe(): JourneyState | null {
    try {
      return this.env.journey();
    } catch {
      return null;
    }
  }

  /** Screens change the journey's pending cuts and Sources draft in place: redraw when they do. */
  private checkJourney(): void {
    if (this.dirty || !this.visible()) return;
    if (journeyKey(this.journeySafe()) !== this.journeyKey) this.render();
  }

  private startWatch(): void {
    if (this.watch) return;
    this.watch = window.setInterval(() => {
      if (!this.host.isConnected) {
        clearInterval(this.watch);
        this.watch = 0;
        return;
      }
      this.checkJourney();
    }, WATCH_MS);
  }
}

/** Timeline length of a clip (0 while its media is unknown). */
function clipLength(c: Clip, p: Project, store: EditorStore): number {
  try {
    return lengthOf(c, store.media ?? {}, p.assets);
  } catch {
    return 0;
  }
}

/** Length of the edit, as the full timeline counts it. */
function projectLength(p: Project, store: EditorStore): number {
  let end = p.duration ?? 0;
  for (const c of p.clips) end = Math.max(end, c.start + clipLength(c, p, store));
  for (const s of p.subtitles?.items ?? []) end = Math.max(end, s.end);
  return end;
}

/** Played tokens by key. */
function playedByKey(doc: ScriptDoc): Map<string, ScriptToken> {
  const m = new Map<string, ScriptToken>();
  for (const tok of doc.tokens) if (!tok.cut) m.set(tok.key, tok);
  return m;
}

/** The earliest played token of a cut (null when none of it plays any more). */
function firstPlayed(c: ReviewCut, played: Map<string, ScriptToken>): ScriptToken | null {
  let best: ScriptToken | null = null;
  for (const k of c.keys) {
    const tok = played.get(k);
    if (tok && (!best || tok.start < best.start)) best = tok;
  }
  return best;
}

/** What of the journey the rows draw, as a string to compare. */
function journeyKey(j: JourneyState | null): string {
  if (!j) return "";
  const r = j.review ? j.review.map((c) => `${c.id}${c.enabled ? "+" : "-"}${c.keys.length}`).join(",") : "-";
  const s = j.sources ? j.sources.map((x) => `${x.assetId}${x.checked ? "+" : "-"}${x.onTimeline ? "t" : ""}${(x.picks ?? []).map((k) => `${k.from}-${k.to}`).join(";")}`).join(",") : "-";
  return `${r}|${s}`;
}
