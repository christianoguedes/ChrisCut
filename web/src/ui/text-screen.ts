/**
 * The "Text" screen: the words said in the edit, in timeline order, from every
 * transcribed clip on the timeline (src/core/script.ts builds it), next to the
 * preview with the real captions and the timeline. Editing the text edits the
 * video, live (every edit is one undo step; the timeline shows it at once):
 *
 * - click a word: the playhead goes there (and it becomes the cursor);
 * - select like a word processor (drag, Shift + click, Shift + arrows,
 *   Ctrl + A); Delete / Backspace cuts the selection out of the video and
 *   closes the gap; struck words (cut, here or on the timeline) come back with
 *   a click;
 * - long pauses are chips: a click cuts or keeps them (threshold in the bar);
 * - the analysis' suggested cuts are underlined, "accept all" cuts them;
 * - drag a selection onto another word: the sentence moves there; Ctrl+C /
 *   Ctrl+X / Ctrl+V copy, cut and paste pieces (before the cursor);
 *
 * and, apart from that, fixing the TEXT never cuts anything: a double click
 * corrects a word (a misheard name), find / replace (Ctrl+F / Ctrl+H) fixes it
 * everywhere, and Enter starts a new caption phrase at the cursor. Those only
 * change what the captions say (`asset.transcriptEdits`).
 *
 * A clip with no transcript shows in its place, with "Transcribe" and the
 * job's progress right there.
 *
 * Drawing, for an hour of talk in one paragraph (thousands of words):
 * - a paragraph is drawn in pieces of a couple of hundred words (`chunkEnds`:
 *   each a <p>, ending at a sentence or a pause), and only the pieces near
 *   what is on screen hold their word elements (`settle`); the others are
 *   empty, as tall as they were (or as they are expected to be). Selection,
 *   find, the cursor and the spoken word are kept by token key, so they work
 *   over text that is not drawn, and going to a word draws its piece first
 *   (`elOf`);
 * - a project change that does not change what the text shows (a caption
 *   look, a b-roll edit, a progress event) draws nothing: `buildScript` gives
 *   the same document back; one that does redraws only the pieces whose words
 *   changed (the others keep their elements, renamed in place when only the
 *   clip id in their keys changed);
 * - selection, find hits and the spoken word change classes only on the words
 *   whose state changed.
 */
import {
  buildScript,
  captionsFromScript,
  chunkEnds,
  copyTokens,
  correctWords,
  deleteTokens,
  moveBlock,
  moveTokens,
  pasteSegments,
  restoreTokens,
  searchScript,
  setCaptionBreak,
  suggestedCuts,
  tokenAt,
  type ScriptDoc,
  type ScriptSegment,
  type ScriptSources,
  type ScriptToken,
} from "../../../src/core/script.js";
import type { SourceInfo } from "../../../src/core/timeline.js";
import type { JobSummary } from "../../../src/server/types.js";
import { fmtNumber, t, tn } from "../../../src/i18n/index.js";
import { api } from "../api.js";
import type { EditorStore } from "../state/store.js";
import { fmtDuration, h } from "./dom.js";
import { iconButton, inlineIcon } from "./icons.js";
import { scrubInput, stateBadge } from "./inspector.js";
import { perfCount } from "../perf.js";
import { chooseEngine } from "./transcribe-engine.js";
import type { AssistantDock } from "./chat.js";

/**
 * The assistant docked in this screen: the editor's own chat, moved into `host`
 * while the screen is open (`enter`) and back to its column when it closes (`leave`).
 */
export type TextAssistantHook = AssistantDock;

export interface TextScreenEnv {
  time(): number;
  playing(): boolean;
  seek(t: number): void;
  message(text: string, kind?: "info" | "error" | "warn"): void;
  /** Settings › Transcription (no way to transcribe yet); `closed` runs when the person closes it. */
  openSettings(closed?: () => void): void;
  /** Where the docked assistant goes, and the hook that puts it there (main.ts wires the chat). */
  assistantHost?: HTMLElement;
  assistant?: TextAssistantHook;
}

const PAUSE_KEY = "chrisCut.textPause";
const PAUSE_DEFAULT = 1;

/** "3.2 s" in the interface's language. */
const fmtS = (s: number) => `${fmtNumber(s, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} s`;

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Where the screen was (per project file): scroll and cursor, to come back to the same place. */
interface Memory {
  scroll: number;
  caret: string | null;
}

/**
 * A piece of a paragraph: its <p>, the tokens it shows and, while it is near
 * what is on screen, their elements. Not drawn, the <p> is empty and as tall
 * as it was when last drawn (or as its text is expected to be).
 */
interface Chunk {
  el: HTMLElement;
  /** Index of its first token in the document. */
  from: number;
  tokens: ScriptToken[];
  /** Per token: a cut mark goes before it (the clip changes there), and its suggestion's note (undefined: none). */
  marks: boolean[];
  notes: (string | undefined)[];
  /** What it starts with, whatever the clip is called: finds it again after an edit. */
  anchor: string;
  chars: number;
  /** The word elements, in the tokens' order (null: not drawn). */
  words: HTMLElement[] | null;
  /** Its height when last measured (null: never). */
  h: number | null;
}

/** Pieces within this many screens of what is visible are drawn; past KEEP screens they are emptied again. */
const NEAR = 1;
const KEEP = 2.5;
/** Documents longer than this search a moment after the last key, not on every one. */
const FIND_DEBOUNCE_TOKENS = 3000;
const NO_HITS: string[][] = [];

export class TextScreen {
  private root = h("div", { class: "script texto", tabindex: "0" });
  private top = h("div", { class: "script-top" });
  private findBar = h("div", { class: "script-findbar", hidden: true });
  private find = h("input", { type: "search", class: "script-find", placeholder: t("script.find") });
  private replaceRow = h("div", { class: "script-replace", hidden: true });
  private replaceIn = h("input", { type: "text", class: "script-replace-in", placeholder: t("texto.replaceWith") });
  private replaceBtn = h("button", { class: "btn sm", "data-act": "text-replace-all", disabled: true });
  private count = h("span", { class: "script-count" });
  private bar = h("div", { class: "script-sel", hidden: true });
  private body = h("div", { class: "script-body" });
  private followBtn: HTMLButtonElement;
  private sugBtn = h("button", { class: "btn sm script-sug-btn", "data-act": "text-accept", hidden: true });
  private pauseBtn = h("button", { class: "btn sm flat script-pause-btn", "data-act": "text-pauses" });
  private captionsBtn: HTMLButtonElement;
  private redoBtn: HTMLButtonElement;

  private scripts: ScriptSources = new Map();
  /** Transcripts we have (asset id → createdAt) and the ones being fetched. */
  private have = new Map<string, string>();
  private transcribed = new Map<string, string>();
  private pending = new Set<string>();
  /** Transcription jobs started here, by asset (a job event has no asset id). */
  private jobs = new Map<string, JobSummary>();
  /** Assets whose captions are made as soon as their transcript arrives (transcribed from here). */
  private autoCaption = new Set<string>();
  /** The engine choice shown in a file's place while the person picks (kept across redraws). */
  private choosing = new Map<string, HTMLElement>();
  /** Asked to transcribe, then went to Settings: asked again when Settings close. */
  private wanted = new Map<string, boolean>();
  /** Transcripts that could not be fetched: their files show "Transcribe" (and are not asked for again). */
  private failed = new Set<string>();
  private doc: ScriptDoc = { blocks: [], tokens: [], untranscribed: [] };
  private index = new Map<string, number>();
  /** The word elements that exist now (the drawn pieces'), by token key. */
  private els = new Map<string, HTMLElement>();
  /** The pieces of the document in reading order (and per paragraph), and the drawn ones. */
  private chunks: Chunk[] = [];
  private blockChunks: Chunk[][] = [];
  private live = new Set<Chunk>();
  /** What is drawn around the words (files, times, what is loading), to draw it again only when it changes. */
  private frameSig: string | null = null;
  /** Height of text per character, learned from the drawn pieces: how tall the others are expected to be. */
  private pxPerChar = 0.35;
  private measured = { h: 0, chars: 0 };
  private bodyWidth = 0;
  /** The body's scroll position, kept from its scroll events (reading it would force a layout). */
  private scrollPos = 0;
  private settling = false;
  /** What is painted now: classes change only on the words whose state changed. */
  private paintedSel = new Set<string>();
  private paintedCaret: string | null = null;
  private paintedBar = "";
  private paintedHits: string[][] = NO_HITS;
  private paintedCur: string[] | undefined;
  private hitOf = new Map<string, number>();
  private findTimer = 0;
  private dropEl: HTMLElement | null = null;
  /** Tells when the spoken word leaves the view while following, without measuring anything per word. */
  private nowWatch: IntersectionObserver;
  private sourcesOf: { media: unknown; map: Map<string, SourceInfo> } | null = null;
  private sugCount = 0;
  /** Suggested cuts still in the edit: key → its note. */
  private sugs = new Map<string, string>();
  private sugKeys: string[] = [];
  private pauseMin = Number(localStorage.getItem(PAUSE_KEY)) || PAUSE_DEFAULT;

  private selected = new Set<string>();
  private anchor: string | null = null;
  private caret: string | null = null;
  private clipboard: ScriptSegment[] = [];
  private hits: string[][] = [];
  private hitIndex = -1;
  private now: string | null = null;
  private follow = true;
  private visible = false;
  private dirty = true;
  private restoreMemory: Memory | null = null;
  /** The word being corrected (double click), in place. */
  private editing: { key: string; input: HTMLInputElement } | null = null;
  /** Mouse gesture in progress. */
  private drag: {
    mode: "select" | "move" | "add";
    from: string;
    x: number;
    y: number;
    moved: boolean;
    target?: { key: string; before: boolean };
    base?: Set<string>;
    /** The word the pointer was over at the last step. */
    over?: string;
  } | null = null;
  /** Dragging a paragraph by its file tag: `to` is the paragraph it would go before. */
  private blockDrag: { from: number; x: number; y: number; moved: boolean; to?: number } | null = null;

  constructor(
    host: HTMLElement,
    private readonly store: EditorStore,
    private readonly env: TextScreenEnv,
  ) {
    this.followBtn = iconButton("play", t("script.follow"), () => this.setFollow(!this.follow), { cls: "sm flat on script-follow" });
    this.captionsBtn = iconButton("caption", t("texto.makeCaptions"), () => this.makeCaptions(), { cls: "sm flat", data: { act: "text-captions" } });
    this.redoBtn = iconButton("refresh", t("texto.retranscribe"), () => this.retranscribe(), { cls: "sm flat", data: { act: "text-retranscribe" } });
    this.top.append(
      this.redoBtn,
      iconButton("search", t("texto.findTip"), () => this.openFind(false), { cls: "sm flat", key: "Ctrl+F", data: { act: "text-find" } }),
      this.followBtn,
      this.captionsBtn,
      h("span", { class: "spacer" }),
      this.sugBtn,
      this.pauseBtn,
    );
    this.sugBtn.onclick = () => this.acceptSuggestions();
    this.pauseBtn.onclick = (e) => this.pauseMenu(e);
    this.findBar.append(
      h(
        "div",
        { class: "script-findrow" },
        this.find,
        this.count,
        iconButton("up", t("script.prev"), () => this.stepHit(-1), { cls: "sm flat" }),
        iconButton("down", t("script.next"), () => this.stepHit(1), { cls: "sm flat" }),
        iconButton("pencil", t("texto.replaceTip"), () => this.openFind(this.replaceRow.hidden), { cls: "sm flat script-replace-toggle", key: "Ctrl+H" }),
        iconButton("close", t("common.close"), () => this.closeFind(), { cls: "sm flat", key: "Esc" }),
      ),
      this.replaceRow,
    );
    this.replaceRow.append(this.replaceIn, this.replaceBtn);
    this.replaceBtn.onclick = () => this.replaceAll();
    this.root.append(this.top, this.findBar, this.body, this.bar);
    host.append(this.root);

    this.find.addEventListener("input", () => {
      clearTimeout(this.findTimer);
      this.findTimer = 0;
      // A long text: one search when the typing pauses (Enter searches at once).
      if (this.doc.tokens.length > FIND_DEBOUNCE_TOKENS) this.findTimer = window.setTimeout(() => this.runFind(true), 120);
      else this.runFind(true);
    });
    this.find.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        if (this.findTimer) this.runFind(true);
        else this.stepHit(e.shiftKey ? -1 : 1);
      } else if (e.key === "Escape") this.closeFind();
    });
    this.replaceIn.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        this.replaceAll();
      } else if (e.key === "Escape") this.closeFind();
    });
    this.body.addEventListener("mousedown", (e) => this.onDown(e));
    this.body.addEventListener("dblclick", (e) => this.onDouble(e));
    window.addEventListener("mousemove", (e) => this.onMove(e));
    window.addEventListener("mouseup", (e) => this.onUp(e));
    this.body.addEventListener(
      "scroll",
      () => {
        if (!this.visible) return;
        this.scrollPos = this.body.scrollTop;
        this.settle();
      },
      { passive: true },
    );
    // A new width: the lines break elsewhere, every piece's height is to be measured again.
    new ResizeObserver((entries) => {
      const w = Math.round(entries[entries.length - 1].contentRect.width);
      if (!w || w === this.bodyWidth) return;
      const first = !this.bodyWidth;
      this.bodyWidth = w;
      if (first) return;
      this.measured = { h: 0, chars: 0 };
      for (const c of this.chunks) c.h = null;
      this.settle();
    }).observe(this.body);
    this.nowWatch = new IntersectionObserver(
      (entries) => {
        const e = entries[entries.length - 1];
        const b = e.rootBounds;
        if (!b || !e.target.isConnected || e.target !== (this.now ? this.els.get(this.now) : undefined)) return;
        if (!this.visible || !this.follow || this.drag || this.editing || !this.env.playing()) return;
        // The root is the body less 8 px above and below: out of it, the word goes to a third of the way down.
        const r = e.boundingClientRect;
        if (r.top < b.top || r.bottom > b.bottom) this.scrollTo(this.scrollPos + r.top - (b.top - 8) - (b.height + 16) / 3);
      },
      { root: this.body, rootMargin: "-8px 0px", threshold: [0, 1] },
    );
    this.store.on((r) => {
      if (r === "project" || r === "history" || r === "media") this.changed();
      else if (r === "selection") this.followSelection();
    });
  }

  get isOpen(): boolean {
    return this.visible;
  }

  /** The screen shows (its tab is open) or hides. */
  show(on: boolean): void {
    if (on === this.visible) return;
    this.visible = on;
    if (on) {
      if (this.env.assistantHost) this.env.assistant?.enter(this.env.assistantHost);
      this.restoreMemory ??= this.recall();
      // A transcript that could not be fetched is asked for again each time the screen opens.
      this.failed.clear();
      void this.load();
      // Its nodes were moved into the window, which resets the scroll: back to where it was.
      this.scrollPos = this.restoreMemory?.scroll ?? 0;
      if (this.dirty) this.render();
      this.applyMemory();
      this.settle();
    } else {
      this.remember();
      this.stopEditing(false);
      this.env.assistant?.leave();
    }
  }

  /** Opens at a clip's words (from the clip's menu), or at the word said at a timeline time (a caption). */
  goTo(o: { clipId?: string; time?: number }): void {
    this.restoreMemory = null;
    if (this.dirty) this.render();
    let k: ScriptToken | undefined;
    if (o.time !== undefined) k = tokenAt(this.doc, o.time + 1e-3) ?? this.doc.tokens.find((x) => !x.cut && x.start >= o.time! - 1e-3 && (!o.clipId || x.clipId === o.clipId));
    if (!k && o.clipId) k = this.doc.tokens.find((x) => x.clipId === o.clipId && !x.cut && x.kind !== "pause") ?? this.doc.tokens.find((x) => x.clipId === o.clipId);
    if (!k) {
      // Not transcribed yet: its place in the text.
      const c = o.clipId ? this.store.project.clips.find((x) => x.id === o.clipId) : undefined;
      const el = c ? this.body.querySelector<HTMLElement>(`section.pending[data-asset="${CSS.escape(c.asset)}"]`) : null;
      el?.scrollIntoView({ block: "center" });
      return;
    }
    this.selected.clear();
    this.anchor = this.caret = k.key;
    this.paintSelection();
    const el = this.elOf(k.key);
    if (el) this.keepInView(el, true);
    this.root.focus({ preventScroll: true });
  }

  private memoryKey(): string {
    return `chrisCut.text:${this.store.snapshot?.file ?? ""}`;
  }

  private recall(): Memory | null {
    try {
      const raw = localStorage.getItem(this.memoryKey());
      return raw ? (JSON.parse(raw) as Memory) : null;
    } catch {
      return null;
    }
  }

  private remember(): void {
    // Kept from the scroll events: by now the window may be hidden already.
    const m: Memory = { scroll: this.scrollPos, caret: this.caret };
    this.restoreMemory = m;
    localStorage.setItem(this.memoryKey(), JSON.stringify(m));
  }

  /** Back where it was: the same scroll and cursor (once the words are there). */
  private applyMemory(): void {
    const m = this.restoreMemory;
    if (!m || !this.doc.tokens.length) return;
    this.restoreMemory = null;
    if (m.caret && this.index.has(m.caret) && !this.selected.size) {
      this.caret = this.anchor = m.caret;
      this.paintSelection();
    }
    this.scrollTo(m.scroll);
  }

  /** Assets that have a transcript (from GET /api/transcripts), with their dates. */
  setTranscripts(list: { assetId: string; createdAt?: string }[]): void {
    this.transcribed = new Map(list.map((x) => [x.assetId, x.createdAt ?? ""]));
    for (const x of list) {
      if (this.have.get(x.assetId) === (x.createdAt ?? "")) continue;
      this.have.delete(x.assetId);
      this.failed.delete(x.assetId);
    }
    for (const id of [...this.scripts.keys()]) if (!this.transcribed.has(id)) this.scripts.delete(id);
    this.changed();
    // Fetched while the editor is idle: the screen then opens with its words at once.
    if (!this.visible) (window.requestIdleCallback ?? ((fn: () => void) => window.setTimeout(fn, 300)))(() => void this.load(true));
  }

  /** A transcript was made or changed: fetch it again. */
  onTranscript(assetId: string): void {
    this.have.delete(assetId);
    this.failed.delete(assetId);
    if (!this.transcribed.has(assetId)) this.transcribed.set(assetId, "");
    void this.load(true);
  }

  /** Job events (fed by main.ts): the progress shows in the clip's place. */
  onJob(job: JobSummary): void {
    if (job.type !== "transcribe") return;
    for (const [assetId, j] of this.jobs) {
      if (j.id !== job.id) continue;
      this.jobs.set(assetId, job);
      if (job.status === "done") {
        this.jobs.delete(assetId);
        this.onTranscript(assetId);
      } else if (job.status === "canceled") this.jobs.delete(assetId);
      if (job.status === "error" || job.status === "canceled") this.autoCaption.delete(assetId);
      this.paintPending();
    }
  }

  /** Fetches the transcripts of the files on the timeline that we do not have yet. */
  private async load(always = false): Promise<void> {
    const p = this.store.project;
    if (!p || (!this.visible && !always && !this.autoCaption.size)) return;
    const used = new Set(p.clips.map((c) => c.asset));
    const want = [...this.transcribed.keys()].filter((id) => used.has(id) && !this.have.has(id) && !this.pending.has(id) && !this.failed.has(id));
    if (!want.length) return;
    await Promise.all(
      want.map(async (id) => {
        this.pending.add(id);
        try {
          const b = await api.transcript(id);
          if (b) {
            this.scripts.set(id, { transcript: b.transcript, analysis: b.analysis });
            this.have.set(id, this.transcribed.get(id) ?? "");
          } else this.failed.add(id);
        } catch {
          // Shown as untranscribed.
          this.failed.add(id);
        } finally {
          this.pending.delete(id);
        }
      }),
    );
    this.changed();
    this.captionNew();
  }

  /** Transcribed from here: its captions come right away (one undo step), unless it has some already. */
  private captionNew(): void {
    const ready = [...this.autoCaption].filter((id) => this.scripts.has(id));
    if (!ready.length) return;
    for (const id of ready) this.autoCaption.delete(id);
    const p = this.store.project;
    const clips = p.clips.filter((c) => ready.includes(c.asset) && !p.subtitles.items.some((it) => it.clip === c.id)).map((c) => c.id);
    if (!clips.length) return;
    const doc = buildScript(p, this.sources, this.scripts, { pauseMin: this.pauseMin });
    this.applyCaptions(captionsFromScript(p, this.sources, doc, clips));
  }

  private get sources(): Map<string, SourceInfo> {
    const media = this.store.media;
    if (this.sourcesOf?.media !== media) this.sourcesOf = { media, map: new Map(Object.entries(media ?? {})) as Map<string, SourceInfo> };
    return this.sourcesOf.map;
  }

  /** A file whose transcript exists and is on its way: its place says so, not "Transcribe". */
  private loading(assetId: string): boolean {
    return this.transcribed.has(assetId) && !this.scripts.has(assetId) && !this.failed.has(assetId);
  }

  private changed(): void {
    this.dirty = true;
    if (this.visible) {
      void this.load();
      this.render();
    }
  }

  // ------------------------------------------------------------ drawing

  /**
   * Draws what changed. Nothing, when the project changed in a way the text
   * does not show; the frame (file names, times, what is loading) when only
   * that did; and when the words did, the pieces whose words changed.
   */
  private render(): void {
    const p = this.store.project;
    if (!p) return;
    this.dirty = false;
    const doc = buildScript(p, this.sources, this.scripts, { pauseMin: this.pauseMin });
    const frame = this.frame(p, doc);
    // `buildScript` gives the same tokens back while everything it reads is the same.
    const words = doc.tokens !== this.doc.tokens || this.frameSig === null;
    if (!words && frame.sig === this.frameSig) {
      this.doc = doc;
      return;
    }
    if (words) {
      this.stopEditing(false);
      if (this.now) this.els.get(this.now)?.classList.remove("now");
      this.now = null;
      this.doc = doc;
      const index = new Map<string, number>();
      for (let i = 0; i < doc.tokens.length; i++) index.set(doc.tokens[i].key, i);
      this.index = index;
      this.sugs.clear();
      this.sugKeys = [];
      const sugs = suggestedCuts(doc, this.scripts);
      for (const s of sugs) {
        for (const k of s.keys) this.sugs.set(k, s.cut.note ?? "");
        this.sugKeys.push(...s.keys);
      }
      this.sugCount = new Set(sugs.map((s) => s.cut.id + s.keys[0])).size;
      for (const k of [...this.selected]) if (!index.has(k)) this.selected.delete(k);
      if (this.caret && !index.has(this.caret)) this.caret = null;
      if (this.anchor && !index.has(this.anchor)) this.anchor = null;
      // The state first (selection, find hits), painted on the words that stay; new and renamed words take it as they are made.
      this.paintSelection();
      this.runFind(false);
    } else this.doc = doc;
    this.frameSig = frame.sig;
    const reused = this.layout(frame, words);
    // A full render: the words changed and no piece of the document before could be kept.
    perfCount(words && !reused && this.chunks.length ? "text.render" : "text.patch");
    this.renderTop();
    // As it was: an edit never scrolls the text.
    this.settle(this.scrollPos);
    this.onTime();
    this.applyMemory();
  }

  /** The parts in timeline order (paragraphs, and the files not transcribed yet where they are) and what their headers say. */
  private frame(p: NonNullable<EditorStore["project"]>, doc: ScriptDoc) {
    const names = new Map(p.assets.map((a) => [a.id, a.name ?? a.path.split(/[\\/]/).pop() ?? a.id]));
    const kinds = new Map(p.assets.map((a) => [a.id, a.type]));
    type Part = { block: number; start: number; sig: string } | { todo: string; start: number; sig: string };
    const head = (id: string, start: number, more: string) => `${id}\u0001${names.get(id) ?? id}\u0001${kinds.get(id)}\u0001${fmtDuration(start)}\u0001${more}`;
    const parts: Part[] = doc.blocks.map((b, i) => ({ block: i, start: b.start, sig: head(b.assetId, b.start, b.speaker ?? "") }));
    for (const id of doc.untranscribed) {
      let start = Infinity;
      for (const c of p.clips) if (c.asset === id && c.start < start) start = c.start;
      const at = parts.findIndex((x) => x.start > start + 1e-6);
      parts.splice(at < 0 ? parts.length : at, 0, { todo: id, start, sig: `?${head(id, start, this.loading(id) ? "1" : "0")}` });
    }
    return { parts, names, kinds, sig: parts.map((x) => x.sig).join("\u0002") };
  }

  /**
   * The sections and, when the words changed, the pieces of each paragraph:
   * a piece that shows the same words keeps its <p> (and its elements, when
   * drawn); the others are new and empty until `settle` draws the ones near
   * the screen. Returns how many pieces were kept.
   */
  private layout(frame: ReturnType<TextScreen["frame"]>, words: boolean): number {
    const { parts, names, kinds } = frame;
    let reused = 0;
    if (words) {
      const old = new Map<string, Chunk[]>();
      for (const c of this.chunks) {
        const list = old.get(c.anchor);
        if (list) list.push(c);
        else old.set(c.anchor, [c]);
      }
      const kept = new Set<Chunk>();
      const chunks: Chunk[] = [];
      let at = 0;
      this.blockChunks = this.doc.blocks.map((b) => {
        const mine: Chunk[] = [];
        let from = 0;
        let lastClip: string | null = null;
        for (const to of chunkEnds(b.tokens)) {
          const tokens = b.tokens.slice(from, to);
          const marks: boolean[] = [];
          const notes: (string | undefined)[] = [];
          let chars = 0;
          for (const k of tokens) {
            // The clip changes here (a cut made on the timeline, a moved piece).
            marks.push(!k.cut && lastClip !== null && k.clipId !== lastClip);
            if (!k.cut) lastClip = k.clipId;
            notes.push(!k.cut && this.sugs.has(k.key) ? this.sugs.get(k.key) : undefined);
            chars += k.text.length + 1;
          }
          const k0 = tokens[0];
          const anchor = `${k0.assetId}\u0001${k0.cut ? 1 : 0}\u0001${k0.wordId ?? `p${Math.round(k0.srcStart * 1000)}`}`;
          let c = old.get(anchor)?.find((x) => !kept.has(x) && sameWords(x, tokens, marks, notes));
          if (c) {
            kept.add(c);
            reused++;
            this.rename(c, tokens);
          } else {
            c = { el: h("p", { class: "script-text" }), from: 0, tokens, marks, notes, anchor, chars, words: null, h: null };
            c.el.style.height = `${this.guess(c)}px`;
          }
          c.from = at + from;
          mine.push(c);
          chunks.push(c);
          from = to;
        }
        at += b.tokens.length;
        return mine;
      });
      for (const c of this.live) if (!kept.has(c)) this.live.delete(c);
      this.chunks = chunks;
      this.els.clear();
      for (const c of this.live) c.words!.forEach((el, i) => this.els.set(c.tokens[i].key, el));
    }

    const sections = [...this.body.querySelectorAll<HTMLElement>(":scope > section.script-block")];
    this.body.querySelector(":scope > .script-empty")?.remove();
    const fileTag = (assetId: string, tip: string) =>
      h(
        "span",
        { class: "script-tag", title: tip },
        inlineIcon(kinds.get(assetId) === "audio" ? "audio" : "video", 13),
        h("span", { class: "script-file" }, names.get(assetId) ?? assetId),
      );
    parts.forEach((part, si) => {
      let sec = sections[si];
      if ("todo" in part) {
        if (!sec || sec.dataset.todo !== part.todo) {
          const fresh = h("section", { class: "script-block pending", "data-asset": part.todo, "data-todo": part.todo }, h("header", { class: "script-head" }), h("div", { class: "script-todo" }));
          if (sec) sec.replaceWith(fresh);
          else this.body.append(fresh);
          sec = fresh;
        }
        if (sec.dataset.head !== part.sig) {
          sec.dataset.head = part.sig;
          sec.querySelector("header")!.replaceChildren(fileTag(part.todo, names.get(part.todo) ?? part.todo), h("span", { class: "script-at" }, fmtDuration(part.start)));
        }
        this.paintTodo(sec, part.todo);
        return;
      }
      const b = this.doc.blocks[part.block];
      if (!sec || sec.dataset.asset !== b.assetId || sec.dataset.todo) {
        const fresh = h("section", { class: "script-block", "data-asset": b.assetId }, h("header", { class: "script-head" }));
        if (sec) sec.replaceWith(fresh);
        else this.body.append(fresh);
        sec = fresh;
      }
      sec.dataset.block = String(part.block);
      const header = sec.querySelector("header")!;
      if (sec.dataset.head !== part.sig) {
        sec.dataset.head = part.sig;
        const head: Node[] = [fileTag(b.assetId, t("script.dragBlock", { name: names.get(b.assetId) ?? b.assetId })), h("span", { class: "script-at" }, fmtDuration(b.start))];
        if (b.speaker) head.push(h("span", { class: "script-speaker" }, b.speaker.replace(/^speaker_?/i, "#")));
        header.replaceChildren(...head);
      }
      patchChildren(sec, [header, ...this.blockChunks[part.block].map((c) => c.el)]);
    });
    for (const sec of sections.slice(parts.length)) sec.remove();
    if (!parts.length) this.body.append(h("p", { class: "hint script-empty" }, t("script.empty")));
    return reused;
  }

  /** How tall a piece that was never measured is expected to be. */
  private guess(c: Chunk): number {
    return Math.max(30, Math.round(c.chars * this.pxPerChar));
  }

  /** A kept piece shows the tokens of the new document: the same words, maybe under new keys (the clip was split). */
  private rename(c: Chunk, tokens: ScriptToken[]): void {
    const was = c.tokens;
    c.tokens = tokens;
    if (!c.words) return;
    for (let i = 0; i < tokens.length; i++) {
      const key = tokens[i].key;
      if (was[i].key === key) continue;
      const el = c.words[i];
      el.dataset.k = key;
      if (tokens[i].br) (el.previousElementSibling as HTMLElement).dataset.br = key;
      this.dress(el, key);
    }
  }

  /** A word element takes the state of its token: selected, the cursor, a find hit, being said. */
  private dress(el: HTMLElement, key: string): void {
    const cl = el.classList;
    cl.toggle("sel", this.selected.has(key));
    cl.toggle("caret", this.caret === key && !this.selected.size);
    cl.toggle("hit", this.hitOf.has(key));
    cl.toggle("cur", !!this.hits[this.hitIndex]?.includes(key));
    cl.toggle("now", this.now === key);
  }

  private draw(c: Chunk): void {
    if (c.words) return;
    const nodes: (Node | string)[] = [];
    const words: HTMLElement[] = [];
    const cur = this.hits[this.hitIndex];
    c.tokens.forEach((k, i) => {
      if (c.marks[i]) nodes.push(h("span", { class: "script-cutmark", "aria-hidden": "true" }, "|"));
      if (k.br) nodes.push(this.breakEl(k));
      const el = this.tokenEl(k);
      if (this.selected.has(k.key)) el.classList.add("sel");
      else if (this.caret === k.key && !this.selected.size) el.classList.add("caret");
      if (this.hitOf.has(k.key)) el.classList.add("hit");
      if (cur?.includes(k.key)) el.classList.add("cur");
      if (this.now === k.key) el.classList.add("now");
      this.els.set(k.key, el);
      words.push(el);
      nodes.push(el, " ");
    });
    c.el.replaceChildren(...nodes);
    c.el.style.height = "";
    c.words = words;
    this.live.add(c);
    perfCount("text.words", words.length);
  }

  private undraw(c: Chunk): void {
    if (!c.words) return;
    c.words.forEach((el, i) => {
      if (this.els.get(c.tokens[i].key) === el) this.els.delete(c.tokens[i].key);
    });
    c.el.replaceChildren();
    c.el.style.height = `${c.h ?? this.guess(c)}px`;
    c.words = null;
    this.live.delete(c);
  }

  /** The piece that holds token number `i`. */
  private chunkAt(i: number): Chunk | undefined {
    let a = 0;
    let b = this.chunks.length;
    while (a < b) {
      const m = (a + b) >> 1;
      if (this.chunks[m].from <= i) a = m + 1;
      else b = m;
    }
    return this.chunks[a - 1];
  }

  /** A token's element, drawing its piece when it is not drawn (it is far from the screen). */
  private elOf(key: string, around = false): HTMLElement | undefined {
    const i = this.index.get(key);
    if (i === undefined) return undefined;
    const c = this.chunkAt(i);
    if (!c) return undefined;
    this.draw(c);
    if (around) {
      // The lines above and below it too (arrow up / down look there).
      const n = this.chunks.indexOf(c);
      for (const x of [this.chunks[n - 1], this.chunks[n + 1]]) if (x) this.draw(x);
    }
    return this.els.get(key);
  }

  private scrollTo(y: number): void {
    this.body.scrollTop = y;
    this.scrollPos = this.body.scrollTop;
    this.settle();
  }

  /**
   * Draws the pieces near what is on screen and empties the ones far from it,
   * so the page holds a couple of screens of words however long the text is.
   * Measures (one layout per pass, of what is drawn only), then writes; again
   * while something changed, because a drawn piece is rarely as tall as it was
   * expected to be. What is on screen stays where it is: the piece at the top
   * of the view is held in place when pieces above it change height.
   * `scroll`: the position to be at (a redraw keeps the one it had).
   */
  private settle(scroll?: number): void {
    // Nothing to place (no words yet): no layout is asked for.
    if (!this.visible || this.settling || !this.chunks.length) return;
    this.settling = true;
    try {
      const rect = (c: Chunk) => c.el.getBoundingClientRect();
      if (scroll !== undefined && this.body.scrollTop !== scroll) this.body.scrollTop = scroll;
      let hold: { c: Chunk; top: number } | null = null;
      const pinned = this.editing ? this.els.get(this.editing.key) : undefined;
      for (let pass = 0; pass < 6; pass++) {
        const view = this.body.getBoundingClientRect();
        if (!view.height) break;
        if (hold && hold.c.el.isConnected) {
          const d = rect(hold.c).top - hold.top;
          if (Math.abs(d) >= 1) this.body.scrollTop += d;
        }
        hold = null;
        const near = view.height * NEAR;
        // The first piece that ends below the top of what is to be drawn (pieces are in page order).
        let a = 0;
        let b = this.chunks.length;
        while (a < b) {
          const m = (a + b) >> 1;
          if (rect(this.chunks[m]).bottom > view.top - near) b = m;
          else a = m + 1;
        }
        const want: Chunk[] = [];
        for (let i = a; i < this.chunks.length; i++) {
          const c = this.chunks[i];
          const r = rect(c);
          if (r.top >= view.bottom + near) break;
          if (!hold && r.bottom > view.top) hold = { c, top: r.top };
          if (!c.words) want.push(c);
        }
        const drop: Chunk[] = [];
        let learned = false;
        for (const c of this.live) {
          const r = rect(c);
          if (c.h === null) {
            this.measured.h += r.height;
            this.measured.chars += c.chars;
            learned = true;
          }
          c.h = r.height;
          if ((r.bottom < view.top - view.height * KEEP || r.top > view.bottom + view.height * KEEP) && !(pinned && c.words!.includes(pinned))) drop.push(c);
        }
        // Writes from here on.
        let wrote = false;
        if (learned && this.measured.chars > 200) {
          const per = this.measured.h / this.measured.chars;
          if (Math.abs(per - this.pxPerChar) > this.pxPerChar * 0.1) {
            this.pxPerChar = per;
            for (const c of this.chunks) if (!c.words && c.h === null) c.el.style.height = `${this.guess(c)}px`;
            wrote = true;
          }
        }
        for (const c of want) this.draw(c);
        for (const c of drop) this.undraw(c);
        if (!wrote && !want.length && !drop.length) break;
      }
      this.scrollPos = this.body.scrollTop;
    } finally {
      this.settling = false;
    }
  }

  private tokenEl(k: ScriptToken): HTMLElement {
    const sug = !k.cut && this.sugs.has(k.key);
    const empty = k.kind !== "pause" && !k.text.trim();
    const cls = ["w", k.kind === "pause" ? "pause" : k.kind === "event" ? "event" : "", k.cut ? "cut" : "", k.edited ? "edited" : "", sug ? "sug" : "", empty ? "hidden-word" : ""].filter(Boolean).join(" ");
    const el = h("span", { class: cls, "data-k": k.key });
    if (k.kind === "pause") {
      el.append(inlineIcon("pause", 11), fmtS(Number.parseFloat(k.text)));
      el.dataset.tip = k.cut ? t("texto.pauseCut") : t("texto.pauseKept");
    } else {
      el.textContent = empty ? "·" : k.text;
      if (k.cut) el.dataset.tip = t("texto.cutWord");
      else if (sug) el.dataset.tip = `${t("texto.suggested")}${this.sugs.get(k.key) ? `: ${this.sugs.get(k.key)}` : ""}`;
      else if (empty) el.dataset.tip = t("texto.hiddenWord");
    }
    return el;
  }

  /** The ↵ before a word that starts a caption phrase: a click takes the break away. */
  private breakEl(k: ScriptToken): HTMLElement {
    const el = h("span", { class: "script-br", "data-br": k.key, "data-tip": t("texto.breakTip") });
    el.append(inlineIcon("enter", 11));
    return el;
  }

  /** The toolbar: suggestions to accept, the pause threshold, what can be done now. */
  private renderTop(): void {
    const n = this.sugKeys.length;
    this.sugBtn.hidden = !n;
    if (n) {
      this.sugBtn.replaceChildren(inlineIcon("spark", 12), tn("texto.suggestions", this.sugCount));
      this.sugBtn.dataset.tip = t("texto.acceptTip");
    }
    this.pauseBtn.replaceChildren(inlineIcon("pause", 12), `> ${fmtS(this.pauseMin)}`);
    this.pauseBtn.dataset.tip = t("texto.pausesTip");
    this.captionsBtn.disabled = !this.doc.tokens.some((k) => !k.cut && k.kind !== "pause");
    this.redoBtn.disabled = !this.doc.blocks.length;
  }

  /** The places of the files without a transcript: "Transcribe", its progress, or what is missing. */
  private paintPending(): void {
    for (const sec of this.body.querySelectorAll<HTMLElement>(":scope > section.pending")) this.paintTodo(sec, sec.dataset.todo!);
  }

  private paintTodo(sec: HTMLElement, assetId: string): void {
    const box = sec.querySelector<HTMLElement>(".script-todo")!;
    const job = this.jobs.get(assetId);
    const running = job && (job.status === "running" || job.status === "queued");
    if (running) {
      const pct = Math.round(job.progress * 100);
      box.replaceChildren(
        h("span", { class: "script-stage" }, job.stage ?? t("transcription.queued")),
        h("span", { class: "bar-bg script-bar" }, h("span", { class: "bar-fg", style: { width: `${pct}%` } })),
        h("span", { class: "script-pct" }, `${pct}%`),
        iconButton("close", t("common.cancel"), () => void api.cancel(job.id), { cls: "sm flat" }),
      );
      return;
    }
    if (this.loading(assetId) && !this.choosing.has(assetId)) {
      box.replaceChildren(stateBadge("script-loading", "working", t("common.loading")));
      return;
    }
    const go = h("button", { class: "btn sm primary script-todo-go", "data-act": "script-transcribe", "data-asset": assetId, onclick: () => void this.transcribe([assetId]) }, inlineIcon("transcript", 14), t("script.transcribe"));
    const choice = this.choosing.get(assetId);
    if (choice) box.replaceChildren(choice);
    else if (job?.status === "error") {
      box.replaceChildren(h("span", { class: "script-error" }, job.error ?? t("transcription.failed")), go, iconButton("settings", t("transcription.openSettings"), () => this.settings(), { cls: "sm flat" }));
    } else box.replaceChildren(go);
  }

  /** The selection and the cursor: classes change on the words that entered or left it, the action bar when what it offers changed. */
  private paintSelection(): void {
    const sel = this.selected;
    const was = this.paintedSel;
    for (const k of was) if (!sel.has(k)) this.els.get(k)?.classList.remove("sel");
    for (const k of sel) if (!was.has(k)) this.els.get(k)?.classList.add("sel");
    this.paintedSel = new Set(sel);
    const caret = sel.size ? null : this.caret;
    if (caret !== this.paintedCaret) {
      if (this.paintedCaret) this.els.get(this.paintedCaret)?.classList.remove("caret");
      if (caret) this.els.get(caret)?.classList.add("caret");
      this.paintedCaret = caret;
    }
    const n = sel.size;
    // Floats over the text (never pushes it), only while something is selected (or ready to paste).
    const canPaste = this.clipboard.length > 0 && !!(this.caret ?? [...sel][0]);
    let played = 0;
    let cut = 0;
    let word: string | undefined;
    for (const k of sel) {
      const x = this.token(k);
      if (!x) continue;
      if (x.cut) cut++;
      else played++;
      if (word === undefined && x.wordId !== undefined) word = x.key;
    }
    const sig = !n && !canPaste ? "" : `${n}|${played > 0}|${cut > 0}|${canPaste}|${word ?? ""}`;
    if (sig === this.paintedBar) return;
    this.paintedBar = sig;
    this.bar.replaceChildren();
    this.bar.hidden = !sig;
    if (this.bar.hidden) return;
    const btn = (act: string, icon: string, tip: string, key: string | undefined, run: () => void, on = true) =>
      on ? iconButton(icon, tip, run, { cls: "sm flat", key, data: { act } }) : null;
    const items = [
      n ? h("span", { class: "script-n" }, tn("script.selected", n)) : null,
      btn("script-delete", "razor", t("script.deleteTip"), "Del", () => this.deleteSel(), played > 0),
      btn("script-restore", "refresh", t("script.restoreTip"), cut && !played ? "Del" : undefined, () => this.restoreSel(), cut > 0),
      btn("script-copy", "copy", t("script.copy"), "Ctrl+C", () => this.copySel(false), played > 0),
      btn("script-cutsel", "split", t("script.cut"), "Ctrl+X", () => this.copySel(true), played > 0),
      btn("script-paste", "paste", t("script.pasteTip"), "Ctrl+V", () => this.paste(), canPaste),
      btn("text-correct", "pencil", t("texto.correctTip"), undefined, () => this.startEditing(word!), word !== undefined),
    ];
    this.bar.append(...items.filter((x): x is HTMLElement => !!x));
  }

  private token(key: string): ScriptToken | undefined {
    const i = this.index.get(key);
    return i === undefined ? undefined : this.doc.tokens[i];
  }

  // ------------------------------------------------------------ transcribing

  /**
   * Starts transcribing files, in place (the progress shows where their words
   * will be). The single place where the engine is chosen (online ElevenLabs or
   * local Whisper, `chooseEngine`): its cards show in the file's place, or under
   * the toolbar for a file already transcribed (transcribe again).
   */
  async transcribe(ids: string[], force = false): Promise<void> {
    if (!ids.length) return;
    const first = ids[0];
    const inPlace = !!this.body.querySelector(`section.pending[data-todo="${CSS.escape(first)}"]`);
    const host = h("div", { class: "script-engine" });
    let pop: HTMLElement | null = null;
    if (inPlace) {
      this.choosing.set(first, host);
      this.paintPending();
    } else {
      document.querySelector(".script-pop")?.remove();
      pop = h("div", { class: "script-pop script-engine-pop", role: "dialog" }, iconButton("close", t("common.cancel"), () => pop?.remove(), { cls: "sm flat script-pop-x" }), host);
      document.body.append(pop);
      const r = this.redoBtn.getBoundingClientRect();
      Object.assign(pop.style, { left: `${Math.max(8, r.left)}px`, top: `${r.bottom + 4}px` });
    }
    const done = () => {
      this.choosing.delete(first);
      pop?.remove();
      this.paintPending();
    };
    try {
      const engines = await api.transcribeEngines();
      const engine = await chooseEngine(host, engines, {
        openSettings: () => {
          for (const id of ids) this.wanted.set(id, force);
          this.settings();
        },
      });
      done();
      if (!engine) return;
      for (const id of ids) {
        this.wanted.delete(id);
        const job = await api.transcribe(id, { force, engine });
        this.jobs.set(id, job);
        this.autoCaption.add(id);
      }
      this.paintPending();
    } catch (e) {
      done();
      this.env.message((e as Error).message, "error");
    }
  }

  /** Settings › Transcription, then (once closed) what was asked is asked again. */
  private settings(): void {
    this.env.openSettings(() => {
      const again = [...this.wanted];
      this.wanted.clear();
      if (again.length) void this.transcribe(again.map(([id]) => id), again.some(([, f]) => f));
    });
  }

  /** "Transcribe again": the file at the cursor (or the first one). */
  private retranscribe(): void {
    const k = (this.caret && this.token(this.caret)) || this.doc.tokens[0];
    if (!k) return;
    const name = this.store.project.assets.find((a) => a.id === k.assetId)?.name ?? k.assetId;
    if (!confirm(t("texto.retranscribeConfirm", { name }))) return;
    void this.transcribe([k.assetId], true);
  }

  /** The look of captions made here: animated ("Highlight") unless the project already chose one. */
  private applyCaptions(next: ReturnType<typeof captionsFromScript>): void {
    if (next === this.store.project) return;
    // A new project object, never a write on one (projects are shared with the undo history and the other views).
    const style = next.subtitles.style.animation === "none" ? { ...next.subtitles.style, animation: "palavra" as const } : next.subtitles.style;
    if (this.store.apply({ ...next, subtitles: { ...next.subtitles, style, hidden: false } })) this.env.message(t("texto.captionsMade"), "info");
  }

  private makeCaptions(): void {
    const p = this.store.project;
    this.applyCaptions(captionsFromScript(p, this.sources, this.doc));
  }

  private acceptSuggestions(): void {
    if (!this.sugKeys.length) return;
    const keys = [...this.sugKeys];
    this.edit((p, s) => deleteTokens(p, s, this.doc, keys));
  }

  private pauseMenu(e: MouseEvent): void {
    document.querySelector(".script-pop")?.remove();
    const pauses = () => this.doc.tokens.filter((k) => k.kind === "pause" && !k.cut).map((k) => k.key);
    const cutAll = h("button", { class: "btn sm primary", "data-act": "text-cut-pauses" });
    const paint = () => {
      const n = pauses().length;
      cutAll.textContent = tn("texto.cutPauses", n);
      cutAll.disabled = !n;
    };
    const scrub = scrubInput(
      this.pauseMin,
      {
        drag: (v) => this.setPauseMin(v, false),
        dragEnd: () => paint(),
        set: (v) => (this.setPauseMin(v, true), paint()),
      },
      { min: 0.3, max: 10, step: 0.1, digits: 1, suffix: "s", perPx: 0.02, tip: t("texto.pausesTip") },
    );
    cutAll.onclick = () => {
      const keys = pauses();
      pop.remove();
      if (keys.length) this.edit((p, s) => deleteTokens(p, s, this.doc, keys));
    };
    paint();
    const pop = h("div", { class: "script-pop", role: "dialog" }, h("label", { class: "f" }, h("span", {}, t("texto.pausesOver")), scrub), cutAll);
    document.body.append(pop);
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    Object.assign(pop.style, { left: `${Math.max(8, r.right - 240)}px`, top: `${r.bottom + 4}px` });
    const off = (ev: MouseEvent) => {
      if (pop.contains(ev.target as Node) || (e.currentTarget as HTMLElement | null)?.contains?.(ev.target as Node)) return;
      pop.remove();
      document.removeEventListener("mousedown", off, true);
    };
    setTimeout(() => document.addEventListener("mousedown", off, true));
  }

  private setPauseMin(v: number, save: boolean): void {
    const next = Math.max(0.3, Math.min(10, Math.round(v * 10) / 10));
    if (next === this.pauseMin && !save) return;
    this.pauseMin = next;
    if (save) localStorage.setItem(PAUSE_KEY, String(next));
    this.render();
  }

  // ------------------------------------------------------------ playhead

  /**
   * The playhead moved: highlight the word being said (and keep it in view while following).
   * Runs on every frame of playback: a binary search, and nothing else until the word changes.
   */
  onTime(): void {
    if (!this.visible) return;
    const key = tokenAt(this.doc, this.env.time())?.key ?? null;
    if (key === this.now) return;
    if (this.now) this.els.get(this.now)?.classList.remove("now");
    this.now = key;
    if (!key) return;
    const following = this.follow && !this.drag && !this.editing && this.env.playing();
    const el = this.els.get(key);
    if (el) {
      el.classList.add("now");
      // Whether it is still in view is the observer's to say (no measuring here).
      if (following) {
        this.nowWatch.disconnect();
        this.nowWatch.observe(el);
      }
    } else if (following) {
      // Said in a part that is not drawn (the person scrolled away): back to it.
      const drawn = this.elOf(key);
      if (drawn) this.keepInView(drawn);
    }
  }

  private keepInView(el: HTMLElement, center = false): void {
    const b = this.body.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    if (center || r.top < b.top + 8 || r.bottom > b.bottom - 8) this.scrollTo(this.body.scrollTop + r.top - b.top - b.height / 3);
    else this.settle();
  }

  private setFollow(on: boolean): void {
    this.follow = on;
    this.followBtn.classList.toggle("on", on);
    if (on) {
      this.now = null;
      this.onTime();
    }
  }

  /** A caption picked on the timeline (or the preview): its words come into view. */
  private followSelection(): void {
    const sel = this.store.selection;
    if (!this.visible || sel?.kind !== "subtitle") return;
    const it = this.store.project.subtitles.items[sel.index];
    if (!it) return;
    const k = tokenAt(this.doc, it.start + 1e-3) ?? this.doc.tokens.find((x) => !x.cut && x.start >= it.start - 1e-3);
    const el = k && this.elOf(k.key);
    if (el) this.keepInView(el);
  }

  // ------------------------------------------------------------ find / replace

  private openFind(replace: boolean): void {
    this.findBar.hidden = false;
    this.replaceRow.hidden = !replace;
    this.findBar.querySelector(".script-replace-toggle")?.classList.toggle("on", replace);
    const sel = [...this.selected].map((k) => this.token(k)).filter((k): k is ScriptToken => !!k && k.kind !== "pause");
    if (sel.length && sel.length <= 6 && !this.find.value) {
      this.find.value = sel.map((k) => k.text).join(" ");
      this.runFind(false);
    }
    (replace && this.find.value ? this.replaceIn : this.find).focus();
    if (!replace) this.find.select();
  }

  private closeFind(): void {
    this.find.value = "";
    this.replaceIn.value = "";
    this.findBar.hidden = true;
    this.runFind(false);
    this.root.focus({ preventScroll: true });
  }

  /**
   * Searches (the words are folded once per document and one more letter only looks at the last
   * matches: `searchScript`) and marks the hits; stepping between hits does not search again.
   */
  private runFind(jump: boolean): void {
    clearTimeout(this.findTimer);
    this.findTimer = 0;
    const q = this.find.value;
    const hits = q.trim() ? searchScript(this.doc, q) : NO_HITS;
    if (hits !== this.hits) {
      this.hits = hits;
      this.hitOf = new Map();
      for (let i = 0; i < hits.length; i++) for (const k of hits[i]) if (!this.hitOf.has(k)) this.hitOf.set(k, i);
    }
    this.replaceBtn.textContent = tn("texto.replaceAll", this.hits.length);
    this.replaceBtn.disabled = !this.hits.length;
    if (!this.hits.length) {
      this.hitIndex = -1;
      this.count.textContent = q.trim() ? t("script.findNone") : "";
      this.paintHits();
      return;
    }
    if (jump || this.hitIndex >= this.hits.length || this.hitIndex < 0) this.hitIndex = jump ? this.firstHitAfterPlayhead() : 0;
    this.showHit(jump);
  }

  /** The hits' marks: on the drawn words that became (or stopped being) a hit, and the current one. */
  private paintHits(): void {
    if (this.paintedHits !== this.hits) {
      for (const ks of this.paintedHits) for (const k of ks) if (!this.hitOf.has(k)) this.els.get(k)?.classList.remove("hit", "cur");
      for (const ks of this.hits) for (const k of ks) this.els.get(k)?.classList.add("hit");
      this.paintedHits = this.hits;
    }
    const cur = this.hits[this.hitIndex];
    if (cur !== this.paintedCur) {
      for (const k of this.paintedCur ?? []) this.els.get(k)?.classList.remove("cur");
      for (const k of cur ?? []) this.els.get(k)?.classList.add("cur");
      this.paintedCur = cur;
    }
  }

  private firstHitAfterPlayhead(): number {
    const now = this.env.time();
    const i = this.hits.findIndex((ks) => (this.token(ks[0])?.start ?? 0) >= now - 1e-3);
    return i < 0 ? 0 : i;
  }

  private stepHit(d: number): void {
    if (!this.hits.length) return this.runFind(true);
    this.hitIndex = (this.hitIndex + d + this.hits.length) % this.hits.length;
    this.showHit(true);
  }

  private showHit(go: boolean): void {
    this.paintHits();
    const ks = this.hits[this.hitIndex];
    this.count.textContent = t("script.findCount", { i: this.hitIndex + 1, n: this.hits.length });
    if (!go) return;
    const el = this.elOf(ks[0]);
    if (el) this.keepInView(el);
    const k = this.token(ks[0]);
    if (k && !k.cut) this.env.seek(k.start);
  }

  /**
   * Replace all: a TEXT correction of every match (never a cut). One word: the
   * matched part of it is replaced; several words: the first takes the new
   * text and the others leave the captions.
   */
  private replaceAll(): void {
    const q = this.find.value.trim();
    const to = this.replaceIn.value;
    if (!q || !this.hits.length) return;
    const changes = new Map<string, string>();
    const re = new RegExp(escapeRe(q), "iu");
    for (const ks of this.hits) {
      if (ks.length === 1) {
        const k = this.token(ks[0])!;
        changes.set(k.key, re.test(k.text) ? k.text.replace(re, to) : to);
      } else ks.forEach((key, i) => changes.set(key, i === 0 ? to : ""));
    }
    const n = this.hits.length;
    const p = this.store.project;
    const next = correctWords(p, this.doc, this.scripts, changes);
    if (next !== p && this.store.apply(next)) this.env.message(tn("texto.replaced", n), "info");
  }

  // ------------------------------------------------------------ correcting a word

  private startEditing(key: string): void {
    const k = this.token(key);
    const el = this.elOf(key);
    if (!k || !el || k.wordId === undefined) return;
    this.stopEditing(false);
    const input = h("input", { class: "script-edit", value: k.text, spellcheck: true, "data-tip": t("texto.correctHint") });
    input.style.width = `${Math.max(3, k.text.length + 1)}ch`;
    input.addEventListener("input", () => (input.style.width = `${Math.max(3, input.value.length + 1)}ch`));
    input.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Enter") {
        e.preventDefault();
        this.stopEditing(true);
        this.root.focus({ preventScroll: true });
      } else if (e.key === "Escape") {
        e.preventDefault();
        this.stopEditing(false);
        this.root.focus({ preventScroll: true });
      } else if (e.key === "Tab") {
        // On to the next (or previous) word.
        e.preventDefault();
        const i = this.index.get(key)!;
        const d = e.shiftKey ? -1 : 1;
        let j = i + d;
        while (j >= 0 && j < this.doc.tokens.length && this.doc.tokens[j].wordId === undefined) j += d;
        const nextKey = this.doc.tokens[j]?.key;
        this.stopEditing(true);
        if (nextKey) this.startEditing(nextKey);
      }
    });
    input.addEventListener("blur", () => setTimeout(() => this.editing?.input === input && this.stopEditing(true)));
    el.replaceChildren(input);
    el.classList.add("editing");
    this.editing = { key, input };
    input.focus();
    input.select();
  }

  private stopEditing(save: boolean): void {
    const ed = this.editing;
    if (!ed) return;
    this.editing = null;
    const k = this.token(ed.key);
    const el = this.els.get(ed.key);
    if (el && k) {
      el.classList.remove("editing");
      el.textContent = k.text.trim() ? k.text : "·";
    }
    if (!save || !k || ed.input.value.trim() === k.text.trim()) return;
    const p = this.store.project;
    const next = correctWords(p, this.doc, this.scripts, [[ed.key, ed.input.value]]);
    if (next !== p) this.store.apply(next);
  }

  /** Enter: a caption phrase starts at the cursor (again: it no longer does). */
  private toggleBreak(): void {
    const key = this.caret ?? [...this.selected].sort((a, b) => this.index.get(a)! - this.index.get(b)!)[0];
    const k = key ? this.token(key) : undefined;
    if (!k || k.wordId === undefined) return;
    const p = this.store.project;
    const next = setCaptionBreak(p, this.doc, k.key, !k.br);
    if (next !== p) this.store.apply(next);
  }

  // ------------------------------------------------------------ mouse

  private keyAt(e: MouseEvent): string | null {
    // From the point, not e.target: during a drag Chrome sends the moves to the element the press began in.
    const hit = document.elementFromPoint(e.clientX, e.clientY) ?? (e.target as Element | null);
    const el = hit?.closest<HTMLElement>(".w[data-k]");
    if (el && !this.body.contains(el)) return null;
    return el?.dataset.k ?? null;
  }

  private onDown(e: MouseEvent): void {
    if (e.button !== 0) return;
    const target = e.target as Element | null;
    if (target?.closest?.(".script-edit, .script-todo")) return;
    const tag = target?.closest?.(".script-tag");
    if (tag) {
      e.preventDefault();
      const sec = tag.closest<HTMLElement>("section.script-block");
      if (sec?.dataset.block !== undefined) this.blockDrag = { from: Number(sec.dataset.block), x: e.clientX, y: e.clientY, moved: false };
      return;
    }
    const br = target?.closest?.<HTMLElement>(".script-br");
    if (br) {
      e.preventDefault();
      const p = this.store.project;
      const next = setCaptionBreak(p, this.doc, br.dataset.br!, false);
      if (next !== p) this.store.apply(next);
      return;
    }
    const key = this.keyAt(e);
    this.root.focus({ preventScroll: true });
    if (!key) {
      if (!e.shiftKey && !e.ctrlKey && !e.metaKey) this.clearSelection();
      return;
    }
    e.preventDefault();
    if (e.shiftKey && (this.anchor ?? this.caret)) {
      this.selectRange((this.anchor ?? this.caret)!, key);
      return;
    }
    if (e.ctrlKey || e.metaKey) {
      this.drag = { mode: "add", from: key, x: e.clientX, y: e.clientY, moved: false, base: new Set(this.selected) };
      return;
    }
    const move = this.selected.has(key) && this.selected.size > 0;
    this.drag = { mode: move ? "move" : "select", from: key, x: e.clientX, y: e.clientY, moved: false };
  }

  private onDouble(e: MouseEvent): void {
    const key = this.keyAt(e);
    const k = key ? this.token(key) : undefined;
    if (!k || k.cut || k.wordId === undefined) return;
    e.preventDefault();
    this.startEditing(k.key);
  }

  private sections(): HTMLElement[] {
    return [...this.body.querySelectorAll<HTMLElement>(":scope > section.script-block:not(.pending)")];
  }

  private clearBlockMarks(): void {
    for (const el of this.body.querySelectorAll(".drop-above, .drop-below, .dragging")) el.classList.remove("drop-above", "drop-below", "dragging");
  }

  /** Where a dragged paragraph would go: before the paragraph under the pointer (or after the last). */
  private onBlockMove(e: MouseEvent): void {
    const d = this.blockDrag!;
    if (!d.moved && Math.hypot(e.clientX - d.x, e.clientY - d.y) < 4) return;
    d.moved = true;
    this.root.classList.add("moving-block");
    this.clearBlockMarks();
    const secs = this.sections();
    const bi = (s: HTMLElement) => Number(s.dataset.block);
    secs.find((s) => bi(s) === d.from)?.classList.add("dragging");
    const under = document.elementFromPoint(e.clientX, e.clientY)?.closest("section.script-block:not(.pending)") as HTMLElement | null;
    let to: number | undefined;
    if (under && secs.includes(under)) {
      const r = under.getBoundingClientRect();
      to = bi(under) + (e.clientY > r.top + r.height / 2 ? 1 : 0);
    } else if (secs.length && e.clientY > secs[secs.length - 1].getBoundingClientRect().bottom) to = this.doc.blocks.length;
    else if (secs.length && e.clientY < secs[0].getBoundingClientRect().top) to = 0;
    d.to = to === undefined || to === d.from || to === d.from + 1 ? undefined : to;
    if (d.to === undefined) return;
    const at = secs.find((s) => bi(s) === d.to);
    if (at) at.classList.add("drop-above");
    else secs[secs.length - 1].classList.add("drop-below");
  }

  private onBlockUp(): void {
    const d = this.blockDrag!;
    this.blockDrag = null;
    this.root.classList.remove("moving-block");
    this.clearBlockMarks();
    if (!d.moved) {
      const b = this.doc.blocks[d.from];
      if (b) this.env.seek(b.start);
      return;
    }
    if (d.to !== undefined) this.edit((p, s) => moveBlock(p, s, this.doc, d.from, d.to!));
  }

  private onMove(e: MouseEvent): void {
    if (this.blockDrag) return this.onBlockMove(e);
    const d = this.drag;
    if (!d) return;
    if (!d.moved && Math.hypot(e.clientX - d.x, e.clientY - d.y) < 4) return;
    d.moved = true;
    const key = this.keyAt(e);
    if (d.mode === "select" || d.mode === "add") {
      // Still over the same word: the selection is the same.
      if (key && key !== d.over) {
        d.over = key;
        this.anchor = d.from;
        this.selectRange(d.from, key, d.mode === "add" ? d.base : undefined);
      }
      return;
    }
    // Read first (where the pointer is in the word), then the marks: on the word that had one and the one that gets it.
    const el = key && !this.selected.has(key) ? this.els.get(key) : undefined;
    const r = el?.getBoundingClientRect();
    this.root.classList.add("moving");
    this.dropEl?.classList.remove("drop-before", "drop-after");
    this.dropEl = null;
    d.target = undefined;
    if (!key || !el || !r) return;
    const before = e.clientX < r.left + r.width / 2;
    el.classList.add(before ? "drop-before" : "drop-after");
    this.dropEl = el;
    d.target = { key, before };
  }

  private onUp(e: MouseEvent): void {
    if (this.blockDrag) return this.onBlockUp();
    const d = this.drag;
    if (!d) return;
    this.drag = null;
    this.root.classList.remove("moving");
    this.dropEl?.classList.remove("drop-before", "drop-after");
    this.dropEl = null;
    if (!d.moved && d.mode === "add") {
      if (this.selected.has(d.from)) this.selected.delete(d.from);
      else this.selected.add(d.from);
      this.anchor = d.from;
      this.caret = null;
      this.paintSelection();
      return;
    }
    if (!d.moved) return this.click(this.keyAt(e) ?? d.from);
    if (d.mode === "move") {
      if (!d.target) {
        if (this.keyAt(e)) this.env.message(t("script.cantMove"));
        return;
      }
      this.edit((p, s) => moveTokens(p, s, this.doc, this.played(), d.target!.key, d.target!.before));
    }
  }

  /**
   * A click: on a word, go there (it becomes the cursor); on a pause chip, cut
   * it or keep it; on struck words, they come back (the struck stretch).
   */
  private click(key: string): void {
    const k = this.token(key);
    if (!k) return;
    if (k.kind === "pause") {
      this.selected.clear();
      if (k.cut) this.edit((p, s) => restoreTokens(p, s, this.doc, [key], this.scripts));
      else this.edit((p, s) => deleteTokens(p, s, this.doc, [key]));
      return;
    }
    if (k.cut) {
      // The struck words around it (same place), up to a pause.
      const i = this.index.get(key)!;
      const same = (x?: ScriptToken) => !!x && x.cut && x.kind !== "pause" && x.clipId === k.clipId && x.side === k.side;
      let a = i;
      let b = i;
      while (same(this.doc.tokens[a - 1])) a--;
      while (same(this.doc.tokens[b + 1])) b++;
      const keys = this.doc.tokens.slice(a, b + 1).map((x) => x.key);
      this.edit((p, s) => restoreTokens(p, s, this.doc, keys, this.scripts));
      return;
    }
    this.selected.clear();
    this.anchor = key;
    this.caret = key;
    this.paintSelection();
    this.env.seek(k.start);
  }

  private selectRange(a: string, b: string, keep?: Set<string>): void {
    const i = this.index.get(a);
    const j = this.index.get(b);
    if (i === undefined || j === undefined) return;
    this.selected = new Set([...(keep ?? []), ...this.doc.tokens.slice(Math.min(i, j), Math.max(i, j) + 1).map((k) => k.key)]);
    this.caret = null;
    this.paintSelection();
  }

  private clearSelection(): void {
    if (!this.selected.size) return;
    this.selected.clear();
    this.paintSelection();
  }

  // ------------------------------------------------------------ keyboard selection

  /** The token one step from `key` (←/→), or on the line above / below (↑/↓), by where they are drawn. */
  private stepFrom(key: string, dir: "left" | "right" | "up" | "down"): string | null {
    const i = this.index.get(key);
    if (i === undefined) return null;
    const tokens = this.doc.tokens;
    if (dir === "left") return tokens[Math.max(0, i - 1)].key;
    if (dir === "right") return tokens[Math.min(tokens.length - 1, i + 1)].key;
    const from = this.elOf(key, true)?.getBoundingClientRect();
    if (!from) return null;
    const d = dir === "up" ? -1 : 1;
    let best: { key: string; dy: number; dx: number } | null = null;
    // Neighbours only: lines hold far fewer than this many words.
    for (let j = i + d, n = 0; j >= 0 && j < tokens.length && n < 400; j += d, n++) {
      const r = this.els.get(tokens[j].key)?.getBoundingClientRect();
      if (!r) continue;
      const dy = (r.top - from.top) * d;
      if (dy < from.height / 2) continue;
      if (best && dy > best.dy + 2) break;
      const dx = Math.abs(r.left + r.width / 2 - (from.left + from.width / 2));
      if (!best || dy < best.dy - 2 || dx < best.dx) best = { key: tokens[j].key, dy, dx };
    }
    return best?.key ?? null;
  }

  private arrow(e: KeyboardEvent): void {
    const dirs: Record<string, "left" | "right" | "up" | "down"> = { ArrowLeft: "left", ArrowRight: "right", ArrowUp: "up", ArrowDown: "down" };
    const dir = dirs[e.key];
    if (!dir) return;
    const keys = [...this.selected].sort((a, b) => this.index.get(a)! - this.index.get(b)!);
    if (e.shiftKey) {
      const anchor = this.anchor ?? this.caret ?? keys[0] ?? this.doc.tokens[0]?.key;
      if (!anchor) return;
      // The moving end: the selection's end away from the anchor.
      const end = keys.length ? (keys[0] === anchor ? keys[keys.length - 1] : keys[0]) : anchor;
      const to = keys.length || dir === "up" || dir === "down" ? this.stepFrom(end, dir) : anchor;
      if (!to) return;
      this.anchor = anchor;
      this.selectRange(anchor, to);
      this.keepVisible(to);
      return;
    }
    const from = keys.length ? (dir === "left" || dir === "up" ? keys[0] : keys[keys.length - 1]) : this.caret;
    const to = from ? (keys.length && (dir === "left" || dir === "right") ? from : this.stepFrom(from, dir)) : this.doc.tokens.find((k) => !k.cut)?.key;
    if (!to) return;
    this.selected.clear();
    this.caret = this.anchor = to;
    this.paintSelection();
    this.keepVisible(to);
    const k = this.token(to);
    if (k && !k.cut) this.env.seek(k.start);
  }

  private keepVisible(key: string): void {
    const el = this.elOf(key);
    if (!el) return;
    const b = this.body.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    if (r.top < b.top + 4) this.scrollTo(this.body.scrollTop - (b.top + 4 - r.top));
    else if (r.bottom > b.bottom - 4) this.scrollTo(this.body.scrollTop + r.bottom - b.bottom + 4);
    else this.settle();
  }

  // ------------------------------------------------------------ edits

  private played(): string[] {
    return [...this.selected].filter((k) => this.token(k)?.cut === false);
  }

  private edit(fn: (p: NonNullable<EditorStore["project"]>, s: Map<string, SourceInfo>) => NonNullable<EditorStore["project"]>): void {
    const p = this.store.project;
    if (!p) return;
    const next = fn(p, this.sources);
    if (next === p) return;
    this.selected.clear();
    this.anchor = null;
    this.store.apply(next);
  }

  private deleteSel(): void {
    const keys = this.played();
    if (!keys.length) return;
    // The playhead goes where the deleted words were: what comes after them now starts there.
    const at = this.token(keys.sort((a, b) => this.index.get(a)! - this.index.get(b)!)[0])?.start;
    this.edit((p, s) => deleteTokens(p, s, this.doc, keys));
    if (at !== undefined) this.env.seek(at);
  }

  private restoreSel(): void {
    const keys = [...this.selected].filter((k) => this.token(k)?.cut);
    if (keys.length) this.edit((p, s) => restoreTokens(p, s, this.doc, keys, this.scripts));
  }

  private copySel(cut: boolean): void {
    const p = this.store.project;
    const keys = this.played();
    if (!p || !keys.length) return;
    this.clipboard = copyTokens(p, this.sources, this.doc, keys);
    // The words also go to the system clipboard, as text.
    const text = keys.map((k) => this.token(k)!).filter((k) => k.kind !== "pause").sort((a, b) => this.index.get(a.key)! - this.index.get(b.key)!).map((k) => k.text).join(" ");
    void navigator.clipboard?.writeText(text).catch(() => {});
    if (cut) this.edit((q, s) => deleteTokens(q, s, this.doc, keys));
    else this.paintSelection();
  }

  private paste(): void {
    const target = this.caret ?? [...this.selected][0];
    if (!this.clipboard.length || !target) return;
    const segs = this.clipboard;
    this.edit((p, s) => pasteSegments(p, s, this.doc, segs, target, true));
  }

  /**
   * Keys while the screen has the focus (not in a field): Delete / Backspace,
   * arrows (Shift: select), Ctrl+A / C / X / V / F / H, Enter (caption break),
   * F2 (correct), Esc. Returns true when handled.
   */
  handleKey(e: KeyboardEvent): boolean {
    if (!this.visible || !this.root.contains(document.activeElement)) return false;
    if ((document.activeElement as HTMLElement).closest("input, textarea")) return false;
    const mod = e.ctrlKey || e.metaKey;
    let done = true;
    if ((e.key === "Delete" || e.key === "Backspace") && !mod) {
      if (this.played().length) this.deleteSel();
      else if (this.selected.size) this.restoreSel();
      // Nothing selected here: Delete must not fall through to the timeline's selection.
    } else if (e.key.startsWith("Arrow") && !mod && !e.altKey) this.arrow(e);
    else if (mod && e.code === "KeyA" && !e.shiftKey) {
      if (this.doc.tokens.length) {
        this.anchor = this.doc.tokens[0].key;
        this.selectRange(this.doc.tokens[0].key, this.doc.tokens[this.doc.tokens.length - 1].key);
      }
    } else if (mod && e.code === "KeyC" && this.selected.size) this.copySel(false);
    else if (mod && e.code === "KeyX" && this.selected.size) this.copySel(true);
    else if (mod && e.code === "KeyV" && this.clipboard.length) this.paste();
    else if (mod && e.code === "KeyF") this.openFind(false);
    else if (mod && e.code === "KeyH") this.openFind(true);
    else if (e.key === "Enter" && !mod) this.toggleBreak();
    else if (e.key === "F2") {
      const key = this.caret ?? [...this.selected][0];
      if (key) this.startEditing(key);
    } else if (e.key === "Escape" && this.blockDrag) {
      this.blockDrag = null;
      this.root.classList.remove("moving-block");
      this.clearBlockMarks();
    } else if (e.key === "Escape" && this.selected.size) this.clearSelection();
    else if (e.key === "Escape" && !this.findBar.hidden) this.closeFind();
    else done = false;
    if (done) e.preventDefault();
    return done;
  }

  /** For tests and the assistant's context: the text as it plays (struck words in [brackets]). */
  get text(): string {
    return this.doc.tokens.map((k) => (k.kind === "pause" ? "" : k.cut ? `[${k.text}]` : k.text)).filter(Boolean).join(" ");
  }
}

/**
 * Makes `parent`'s children exactly `want`, moving as little as possible: what
 * is gone is removed first, then what is new goes in at its place (nodes that
 * stay keep their place, so the browser does not lay them out again).
 */
function patchChildren(parent: HTMLElement, want: Node[]): void {
  if (parent.childNodes.length === want.length && want.every((n, i) => parent.childNodes[i] === n)) return;
  const keep = new Set(want);
  for (const n of [...parent.childNodes]) if (!keep.has(n)) n.remove();
  let cur = parent.firstChild;
  for (const n of want) {
    if (n === cur) cur = cur.nextSibling;
    else parent.insertBefore(n, cur);
  }
}

/** A piece shows exactly these tokens already: the same words, marks and suggestions (their keys may differ). */
function sameWords(c: Chunk, tokens: ScriptToken[], marks: boolean[], notes: (string | undefined)[]): boolean {
  if (c.tokens.length !== tokens.length) return false;
  for (let i = 0; i < tokens.length; i++) {
    const a = c.tokens[i];
    const b = tokens[i];
    if (a.kind !== b.kind || a.cut !== b.cut || a.text !== b.text || !a.br !== !b.br || !a.edited !== !b.edited || c.marks[i] !== marks[i] || c.notes[i] !== notes[i]) return false;
  }
  return true;
}
