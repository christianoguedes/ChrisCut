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
 */
import {
  buildScript,
  captionsFromScript,
  copyTokens,
  correctWords,
  deleteTokens,
  moveBlock,
  moveTokens,
  PAUSE_MIN,
  pasteSegments,
  restoreTokens,
  searchScript,
  setCaptionBreak,
  tokenAt,
  type ScriptDoc,
  type ScriptSegment,
  type ScriptSources,
  type ScriptToken,
} from "../../../src/core/script.js";
import { applyCaptionTranslation } from "../../../src/core/caption-translate.js";
import { applyJumpZoom, applyReview, LEVEL_KINDS, removeJumpZoom, PAUSE_CUT_DEFAULT, reviewCuts, type CutKind, type ReviewCut } from "../../../src/core/text-journey.js";
import { lengthOf } from "../../../src/core/edit.js";
import { mergeSpeakers, personSpeech, renameSpeaker, scriptTurns, speakerLabel, type SpeakerTurn } from "../../../src/core/speakers.js";
import { frameSize, type Project } from "../../../src/schema/project.js";
import type { SourceInfo } from "../../../src/core/timeline.js";
import type { JobSummary } from "../../../src/server/types.js";
import { fmtNumber, t, tn, type MessageKey } from "../../../src/i18n/index.js";
import { api, textAiFailure, withEnvelope } from "../api.js";
import type { EditorStore } from "../state/store.js";
import { fmtDuration, h, leftText } from "./dom.js";
import { iconButton, inlineIcon } from "./icons.js";
import { openMenu } from "./menu.js";
import { pauseCombo } from "./pause-combo.js";
import { buildReview, cutsSession } from "./text-steps/cuts.js";
import { chooseEngine } from "./transcribe-engine.js";
import type { AssistantDock } from "./chat.js";
import { CaptionLines, openTranslateMenu, setCaptionsLanguage, spokenLanguage, styledProject, translateLabel } from "./caption-lines.js";
import { applyLastOrDefaultCaptionStyle } from "../caption-defaults.js";
import { filePassages } from "./text-steps/sources.js";
import { foundHighlights, onHighlights, playStretch, TextMore } from "./text-more.js";
import { cutsHidden, registerTextScreen, setTextPrefs, textPrefs, textScreen, type AiTextLink, type TextCtx } from "./text-mode.js";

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
  /** "Edit with AI" (the guided path, docs/AI-JOURNEY.md): offered when the timeline is empty. */
  openJourney?(): void;
}

/** Shortest pause drawn as a pill in "As spoken" (s); "Clean" uses PAUSE_MIN. */
const SPOKEN_PAUSE_MIN = 0.3;
/** A struck stretch of at least this many words is collapsed into one pill ("✂ 12.4 s removed"). */
const COLLAPSE_WORDS = 15;
/** The six kinds of cut (3.8), in their order. */
const KINDS: CutKind[] = ["pausa", "hesitacao", "som", "repeticao", "erro", "fora"];
const KIND_LABEL: Record<CutKind, MessageKey> = {
  pausa: "script.kindPausa",
  hesitacao: "script.kindHesitacao",
  som: "script.kindSom",
  repeticao: "script.kindRepeticao",
  erro: "script.kindErro",
  fora: "script.kindFora",
};
const kindLabel = (k: CutKind) => t(KIND_LABEL[k]);

/** "3.2 s" in the interface's language. */
const fmtS = (s: number) => `${fmtNumber(s, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} s`;
/** "10" or "2.5" (the pause threshold of the toolbar). */
const fmtN = (s: number) => fmtNumber(s, { maximumFractionDigits: 1 });

/** How long after a double click the word opens for correcting (a third click selects the paragraph instead), ms. */
const DOUBLE_FIX_DELAY = 300;
/** The Fix-word field grows by this many characters at a time. */
const WIDTH_STEP = 8;

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Where the screen was (per project file): scroll and cursor, to come back to the same place. */
interface Memory {
  scroll: number;
  caret: string | null;
}

/**
 * Words of one clip drawn together (a stretch of one clip, all played or all struck):
 * its element, the keys of its word elements (none when collapsed into a pill), how
 * it was drawn (`head`: view, collapsed, clip mark), its tokens and their suggestion marks.
 */
interface Run {
  el: HTMLElement;
  keys: string[];
  head: string;
  toks: ScriptToken[];
  sugs: string[];
}

/** A pending suggestion on a token: its cut and whether it is struck (enabled) now. */
interface SugMark {
  cut: ReviewCut;
  kind: CutKind;
}

export class TextScreen {
  private root = h("div", { class: "script texto", tabindex: "0" });
  /** The two toolbar rows (E1.1, E1.2): in the shell's bar while the editor shows. */
  private tools = h("div", { class: "te-tools" });
  private row1 = h("div", { class: "te-row te-row1", role: "toolbar" });
  private row2 = h("div", { class: "te-row te-selrow", role: "toolbar", "aria-label": t("script.selection") });
  private findBar = h("div", { class: "script-findbar", hidden: true });
  private find = h("input", { type: "search", class: "script-find", placeholder: t("script.find") });
  private replaceRow = h("div", { class: "script-replace", hidden: true });
  private replaceIn = h("input", { type: "text", class: "script-replace-in", placeholder: t("texto.replaceWith") });
  private replaceBtn = h("button", { class: "btn sm", "data-act": "text-replace-all", disabled: true });
  private count = h("span", { class: "script-count" });
  /** The floating bar over the selection: Remove from the video and Listen. */
  private bar = h("div", { class: "script-sel", hidden: true });
  private body = h("div", { class: "script-body" });
  /** E2: the captions list (P10's CaptionLines) lives here. */
  private capHost = h("div", { class: "te-captions", hidden: true });
  /** "Translate" of the Text step: its progress line (captions being translated), above the text. */
  private trHead = h("div", { class: "te-tr-busy", hidden: true });
  private trRun: { cancel(): void } | null = null;
  /** E1.4: at most two contextual offers, bottom left. */
  private offers = h("div", { class: "te-offers", hidden: true });
  /** E3: the More actions panel covers the text. */
  private moreHost = h("div", { class: "te-more-host" });
  /** The cuts panel above the text (Cut tab): the six kinds with their switches, the pause threshold, ◀ ▶, Remove N. */
  private sugTop = h("div", { class: "te-sugs te-sugs-top", hidden: true });
  private pauseBtn = h("button", { type: "button", class: "btn te-btn", "data-act": "text-pauses", "data-tip": t("script.cutPausesTip") });
  private moreBtn = h("button", { type: "button", class: "btn te-btn", "data-act": "text-more", "aria-expanded": "false" });
  private lengthEl = h("span", { class: "te-length" });
  private selBtns = new Map<string, HTMLButtonElement>();

  private scripts: ScriptSources = new Map();
  /** Transcripts we have (asset id → createdAt) and the ones being fetched. */
  private have = new Map<string, string>();
  /** How many times each bundle changed on the server (a fetch already on its way may hold the older one). */
  private gen = new Map<string, number>();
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
  private doc: ScriptDoc = { blocks: [], tokens: [], untranscribed: [] };
  private index = new Map<string, number>();
  private els = new Map<string, HTMLElement>();
  /** The runs drawn, by their first token: one that is the same is kept; one whose words only changed text is patched in place. */
  private runs = new Map<string, Run>();
  /** The words that carry the selection or the cursor mark now. */
  private marked = new Set<HTMLElement>();
  /** Pending suggestions (E1.3, E1.5) on their tokens, and the list in reading order. */
  private sugs = new Map<string, SugMark>();
  private sugList: ReviewCut[] = [];
  /** The local pause cut this editor built (when the journey left no review), with the person's choices. */
  private ownReview: ReviewCut[] | null = null;
  private dismissed = new Set<string>();
  private enabledBy = new Map<string, boolean>();
  /** The Pauses switch as the person left it (null: not touched): pauses a new threshold brings follow it. */
  private pausesOn: boolean | null = null;
  private sugCurrent = 0;
  /** Struck stretches the person opened (by their first key): shown word by word instead of a pill. */
  private expanded = new Set<string>();
  /** How the text is drawn (E1.1); remembered. */
  private view: "clean" | "spoken" = textPrefs().view ?? "clean";
  /** While the "Cut pauses" popover is open: its threshold (the text shows only those pauses). */
  private pausePreview: number | null = null;
  /** The editor's tab (E1 Cut, E2 Captions). */
  private tab: "cut" | "captions" = "cut";
  private capLines: CaptionLines | null = null;
  private more: TextMore | null = null;
  /** The shell's context while the editor screen is on show (null otherwise). */
  private ctx: TextCtx | null = null;
  private chipKey = "";
  private tlSel = "";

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
  /** A double click's correction waiting for a possible third click (the paragraph). */
  private fixTimer = 0;
  /** The word being corrected, in place. */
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
    /** Pressed between words (no word under the pointer): a click there only clears the selection. */
    gap?: boolean;
    /** The pointer's last place (the edge scroll selects on from there). */
    px?: number;
    py?: number;
  } | null = null;
  /** The scroll while a selection is dragged against the top or bottom edge of the text. */
  private edgeScroll = 0;
  /** Dragging a paragraph by its handle or file tag: `to` is the paragraph it would go before. */
  private blockDrag: { from: number; x: number; y: number; moved: boolean; to?: number } | null = null;

  constructor(
    host: HTMLElement,
    private readonly store: EditorStore,
    private readonly env: TextScreenEnv,
  ) {
    this.buildTools();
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
    // The toolbars start inside the screen; the shell's bar takes them while the editor shows.
    this.root.append(this.tools, this.findBar, this.trHead, this.sugTop, this.body, this.capHost, this.offers, this.bar, this.moreHost);
    this.root.classList.add(`view-${this.view}`);
    host.append(this.root);

    this.find.addEventListener("input", () => this.runFind(true));
    this.find.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        this.stepHit(e.shiftKey ? -1 : 1);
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
    this.body.addEventListener("scroll", () => this.placeBar(), { passive: true });
    this.bar.addEventListener("mousedown", (e) => e.preventDefault());
    window.addEventListener("mousemove", (e) => this.onMove(e));
    window.addEventListener("mouseup", (e) => this.onUp(e));
    this.store.on((r) => {
      if (r === "project" || r === "history" || r === "media") this.changed();
      else if (r === "selection") this.followSelection();
    });
    onHighlights(() => this.paintOffers());
    // The shell (text-mode.ts) registers the editor screen when it is built, right after this
    // screen (main.ts): wrap it once that ran, so this screen gets the shell's context.
    queueMicrotask(() => this.registerScreen());
  }

  /**
   * The editor screen of Text mode: the shell's own (which moves this screen into the
   * content column), plus this screen's toolbars, side tab, chips and timeline selection.
   */
  private registerScreen(): void {
    const shell = textScreen("editor");
    if (!shell || (shell as { owner?: unknown }).owner === this) return;
    registerTextScreen({
      id: "editor",
      owner: this,
      mount: (host, ctx, params) => {
        const off = shell.mount(host, ctx, params);
        this.attach(ctx, params);
        return () => {
          this.detach();
          off();
        };
      },
    } as Parameters<typeof registerTextScreen>[0] & { owner: TextScreen });
  }

  /** The editor screen is mounted: the toolbars go to the shell's bar; params `{ tab: "captions", caption?, more? }`. */
  private attach(ctx: TextCtx, params?: Record<string, unknown>): void {
    this.ctx = ctx;
    ctx.setToolbar(this.tools);
    this.chipKey = "";
    this.tlSel = "";
    this.more = new TextMore(this.moreHost, ctx, {
      captions: (act) => {
        this.setTab("captions");
        if (act) this.capLines?.toolbar().querySelector<HTMLButtonElement>(`[data-act="${act}"]`)?.click();
      },
      closed: () => this.moreClosed(),
      viewChanged: () => this.paintChips(),
    });
    // From Edit with AI (11.5): the way back applies what is struck first.
    if (ctx.ai()) ctx.setAiBack(() => this.applySugs());
    // show(true) ran before this context existed, so its suggestions could not read the
    // journey's review (S2c's cuts left pending, X8): draw them again now that they can.
    if (this.dirty || ctx.journey.review || ctx.ai()) this.render();
    this.setTab(params?.tab === "captions" ? "captions" : "cut", typeof params?.caption === "number" ? { index: params.caption } : undefined);
    this.paintSide();
    this.paintOffers();
    if (params?.more === "highlights") this.openMore("highlights");
  }

  private detach(): void {
    this.closePops();
    this.more?.destroy();
    this.more = null;
    this.root.classList.remove("more-open");
    this.tools.classList.remove("more-open");
    this.paintMoreBtn();
    this.capLines?.hide();
    this.ctx = null;
    this.sugTop.hidden = true;
    this.root.prepend(this.tools);
  }

  /** The toolbars: E1.1 (row 1) and E1.2 (the selection row, always there). */
  private buildTools(): void {
    const keep = <E extends HTMLElement>(b: E): E => {
      // The text keeps the focus (its keys keep working).
      b.addEventListener("mousedown", (e) => e.preventDefault());
      return b;
    };
    this.pauseBtn.onclick = (e) => this.pauseMenu(e);
    this.moreBtn.onclick = () => (this.more?.isOpen ? this.more.close() : this.openMore("menu"));
    for (const b of [this.pauseBtn, this.moreBtn]) keep(b);
    this.tools.append(this.row1, this.row2);

    const btn = (act: string, icon: string, label: string, tip: string, run: () => void, key?: string) => {
      // Icons only: the action's name and what it does in the tooltip (no text clutter on the row).
      const b: HTMLButtonElement = h(
        "button",
        { type: "button", class: "btn te-btn te-ico", "data-act": act, "data-tip": `${label}\n${tip}`, "aria-label": label, ...(key ? { "data-key": key } : {}), disabled: true },
        inlineIcon(icon, 16),
      );
      b.onclick = () => {
        run();
        // Fix word puts its field in the text: the focus stays there.
        if (!this.editing) this.root.focus({ preventScroll: true });
      };
      this.selBtns.set(act, keep(b));
      return b;
    };
    this.row2.append(
      btn("sel-listen", "play", t("script.listen"), t("script.listenTip"), () => this.listenSel()),
      btn("script-delete", "trash", t("script.remove"), t("script.deleteTip"), () => this.deleteSel(), "Del"),
      btn("script-restore", "restore", t("script.restore"), t("script.restoreTip"), () => this.restoreSel()),
      btn("script-copy", "copy", t("script.copy"), t("script.copyTip"), () => this.copySel(false)),
      btn("script-cutsel", "razor", t("script.cutToMove"), t("script.cutToMoveTip"), () => this.copySel(true)),
      btn("script-paste", "paste", t("script.pasteHere"), t("script.pasteTip"), () => this.paste()),
      btn("text-correct", "pencil", t("script.fixWord"), t("texto.correctTip"), () => this.fixWord(), "F2"),
    );
    this.paintRow1();
  }

  /** Row 1: the tab's own buttons, More actions and the length (the step bar switches the tabs). */
  private paintRow1(): void {
    const seg = (items: { act: string; icon?: string; label: string; tip: string; on: boolean; run: () => void }[]) =>
      h(
        "div",
        { class: "te-seg", role: "group" },
        ...items.map((it) => {
          const b = h("button", { type: "button", class: `te-seg-btn${it.on ? " on" : ""}`, "data-act": it.act, "data-tip": it.tip, "aria-pressed": String(it.on) }, it.icon ? inlineIcon(it.icon, 14) : null, h("span", {}, it.label));
          b.addEventListener("mousedown", (e) => e.preventDefault());
          b.onclick = it.run;
          return b;
        }),
      );
    const findBtn = h("button", { type: "button", class: "btn te-btn", "data-act": "text-find", "data-tip": t("texto.findTip"), "data-key": "Ctrl+F" }, inlineIcon("search", 14), h("span", {}, t("script.findBtn")));
    findBtn.onclick = () => this.openFind(false);
    // The editor's two tabs, Cut and Captions, at the left of the row.
    const tabs = h(
      "div",
      { class: "te-seg te-tabs", role: "radiogroup", "aria-label": t("textShell.tabs") },
      ...(["cut", "captions"] as const).map((tab) => {
        const on = this.tab === tab;
        const b = h("button", { type: "button", role: "radio", class: `te-seg-btn${on ? " on" : ""}`, "data-act": "text-tab", "data-tab": tab, "aria-checked": String(on) }, h("span", {}, t(tab === "cut" ? "textShell.step3" : "textShell.step4")));
        b.addEventListener("mousedown", (e) => e.preventDefault());
        b.onclick = () => {
          if (this.tab !== tab) this.setTab(tab);
        };
        return b;
      }),
    );
    const items: Node[] = [tabs];
    if (this.tab === "cut") {
      items.push(
        seg([
          { act: "view-clean", label: t("script.viewClean"), tip: t("script.viewCleanTip"), on: this.view === "clean", run: () => this.setView("clean") },
          { act: "view-spoken", label: t("script.viewSpoken"), tip: t("script.viewSpokenTip"), on: this.view === "spoken", run: () => this.setView("spoken") },
        ]),
        findBtn,
        this.pauseBtn,
        this.cutTools(),
        this.translateButton(),
      );
    } else {
      items.push(findBtn);
    }
    items.push(this.moreBtn, h("span", { class: "spacer" }), this.lengthEl);
    this.row1.replaceChildren(...items);
    this.paintTop();
  }
  get isOpen(): boolean {
    return this.visible;
  }

  /** The screen shows (its tab is open) or hides. */
  show(on: boolean): void {
    if (on === this.visible) return;
    this.visible = on;
    if (on) {
      // Idempotent: if the shell (re)registered its editor screen after the first wrap, the next mount gets the toolbars.
      this.registerScreen();
      if (this.env.assistantHost) this.env.assistant?.enter(this.env.assistantHost);
      this.restoreMemory ??= this.recall();
      void this.load();
      if (this.dirty) this.render();
      this.applyMemory();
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
    const el = this.els.get(k.key);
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
    const m: Memory = { scroll: this.body.scrollTop, caret: this.caret };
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
    this.body.scrollTop = m.scroll;
  }

  /** Assets that have a transcript (from GET /api/transcripts), with their dates. */
  setTranscripts(list: { assetId: string; createdAt?: string }[]): void {
    this.transcribed = new Map(list.map((x) => [x.assetId, x.createdAt ?? ""]));
    for (const x of list) if (this.have.get(x.assetId) !== (x.createdAt ?? "")) this.have.delete(x.assetId);
    for (const id of [...this.scripts.keys()]) if (!this.transcribed.has(id)) this.scripts.delete(id);
    this.changed();
  }

  /** A transcript was made or changed: fetch it again. */
  onTranscript(assetId: string): void {
    this.gen.set(assetId, (this.gen.get(assetId) ?? 0) + 1);
    this.have.delete(assetId);
    if (!this.transcribed.has(assetId)) this.transcribed.set(assetId, "");
    void this.load(true);
  }

  /** Job events (fed by main.ts): the progress shows in the clip's place. */
  onJob(job: JobSummary): void {
    // A file's envelope was made (of the voice alone, it takes a while): the cuts from now on use it.
    if (job.type === "envelope" && job.status === "done" && job.assetId && this.scripts.has(job.assetId)) void withEnvelope(this.scripts, job.assetId);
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
    const want = [...this.transcribed.keys()].filter((id) => used.has(id) && !this.have.has(id) && !this.pending.has(id));
    if (!want.length) return;
    let again = false;
    /** Transcripts whose readable text (the AI pass) arrived now, as they were before it. */
    const raw: ScriptSources = new Map();
    await Promise.all(
      want.map(async (id) => {
        this.pending.add(id);
        const gen = this.gen.get(id) ?? 0;
        try {
          const b = await api.transcript(id);
          if (b) {
            const old = this.scripts.get(id);
            if (old && !old.analysis && b.analysis) raw.set(id, old);
            this.scripts.set(id, { transcript: b.transcript, analysis: b.analysis, envelope: old?.envelope });
            if (!this.scripts.get(id)!.envelope) void withEnvelope(this.scripts, id);
            // Changed again while this one was on its way (the AI pass stored its analysis right after the
            // transcript): this answer may be the older bundle, so it is fetched again.
            if ((this.gen.get(id) ?? 0) === gen) this.have.set(id, this.transcribed.get(id) ?? "");
            else again = true;
          }
        } catch {
          /* shown as untranscribed */
        } finally {
          this.pending.delete(id);
        }
      }),
    );
    this.changed();
    this.recaption(raw);
    this.captionNew();
    if (again) void this.load(true);
  }

  /**
   * A transcript's readable text arrived (the AI pass ends after the transcript itself, and its
   * captions were made from the raw words meanwhile, with no punctuation to end a phrase at):
   * the captions of its clips that nobody touched since are made again from it, as part of the
   * step that made them. A translation is left alone.
   */
  private recaption(raw: ScriptSources): void {
    const p = this.store.project;
    if (!raw.size || !p.subtitles.items.length || p.subtitles.language) return;
    type Item = Project["subtitles"]["items"][number];
    const of = (q: Project, clip: string) => q.subtitles.items.filter((it) => it.clip === clip);
    const same = (a: Item[], b: Item[]) =>
      a.length === b.length && a.every((x, i) => x.text === b[i].text && Math.abs(x.start - b[i].start) < 1e-3 && Math.abs(x.end - b[i].end) < 1e-3);
    const clips = p.clips.filter((c) => raw.has(c.asset) && of(p, c.id).length).map((c) => c.id);
    if (!clips.length) return;
    const before: ScriptSources = new Map(this.scripts);
    for (const [id, s] of raw) before.set(id, s);
    const was = captionsFromScript(p, this.sources, buildScript(p, this.sources, before), clips);
    const untouched = clips.filter((id) => same(of(p, id), of(was, id)));
    if (!untouched.length) return;
    const next = captionsFromScript(p, this.sources, buildScript(p, this.sources, this.scripts), untouched);
    if (untouched.some((id) => !same(of(p, id), of(next, id)))) this.store.amend(next);
  }

  /** Transcribed from here: its captions come right away (one undo step), unless it has some already. */
  private captionNew(): void {
    const ready = [...this.autoCaption].filter((id) => this.scripts.has(id));
    if (!ready.length) return;
    for (const id of ready) this.autoCaption.delete(id);
    const p = this.store.project;
    const clips = p.clips.filter((c) => ready.includes(c.asset) && !p.subtitles.items.some((it) => it.clip === c.id)).map((c) => c.id);
    if (!clips.length) return;
    const doc = buildScript(p, this.sources, this.scripts);
    if (p.subtitles.items.length) {
      const before = new Set(p.subtitles.items.map((it) => it.id ?? ""));
      this.applyCaptions(captionsFromScript(p, this.sources, doc, clips));
      if (p.subtitles.language) void this.translateNew(p.subtitles.language, before);
      return;
    }
    // The project's first captions start from the last look used, else the default style (D2):
    // the look and the captions in one undo step (a custom animation's file is written first).
    const { width, height } = frameSize(p);
    void applyLastOrDefaultCaptionStyle(width, height, (look) => {
      const now = this.store.project;
      if (now.subtitles.items.length) return;
      const next = captionsFromScript(styledProject(now, look), this.sources, buildScript(now, this.sources, this.scripts), clips);
      if (next.subtitles.items.length) this.applyCaptions(next, { keepLook: true });
    }).catch((e: Error) => this.env.message(e.message, "error"));
  }

  /**
   * The captions are a translation (`subtitles.language`): the ones just made from
   * the text (ids not in `before`) are translated too, in a second undo step, if
   * they are still there as they were made.
   */
  private async translateNew(language: string, before: Set<string>): Promise<void> {
    const made = this.store.project;
    const fresh = made.subtitles.items.map((it, i) => (before.has(it.id ?? "") ? -1 : i)).filter((i) => i >= 0);
    if (!fresh.length) return;
    try {
      const a = await api.textAiTranslate({ language, items: fresh.map((i) => ({ text: made.subtitles.items[i].text })) });
      const now = this.store.project;
      const texts = now.subtitles.items.map(() => "");
      for (const [n, i] of fresh.entries()) {
        const it = made.subtitles.items[i];
        const j = now.subtitles.items.findIndex((x) => x.id === it.id && x.text === it.text);
        if (j >= 0) texts[j] = a.texts[n] ?? "";
      }
      if (texts.some(Boolean)) this.store.apply(applyCaptionTranslation(now, texts, a.language));
    } catch (e) {
      if (textAiFailure(e as Error) !== "canceled") this.env.message((e as Error).message, "error");
    }
  }

  private get sources(): Map<string, SourceInfo> {
    return new Map(Object.entries(this.store.media ?? {})) as Map<string, SourceInfo>;
  }

  private changed(): void {
    this.dirty = true;
    if (this.visible) {
      void this.load();
      this.render();
    }
  }

  // ------------------------------------------------------------ drawing

  /** Shortest pause in the doc: the popover's threshold while it is open, else the view's. */
  private docPauseMin(): number {
    if (this.pausePreview !== null) return this.pausePreview;
    // Never above the pause cut's threshold: the pauses it would cut must be in the text.
    return Math.min(this.view === "spoken" ? SPOKEN_PAUSE_MIN : PAUSE_MIN, this.pauseCut());
  }

  /** The pause cut's threshold: the last value chosen anywhere (D1), else PAUSE_CUT_DEFAULT. */
  private pauseCut(): number {
    return textPrefs().pauseCut ?? PAUSE_CUT_DEFAULT;
  }

  private render(): void {
    const p = this.store.project;
    if (!p) return;
    this.dirty = false;
    // Read before anything changes (a read after a change lays the whole text out again).
    const scroll = this.body.scrollTop;
    /** Paragraphs or runs were added, removed or moved (a text patched in place keeps the scroll as it is). */
    let moved = false;
    this.stopEditing(false);
    this.doc = buildScript(p, this.sources, this.scripts, { pauseMin: this.docPauseMin() });
    this.index = new Map(this.doc.tokens.map((k, i) => [k.key, i]));
    this.computeSugs();
    if (this.now) this.els.get(this.now)?.classList.remove("now");
    for (const ks of this.hits) for (const k of ks) this.els.get(k)?.classList.remove("hit", "cur");
    this.els.clear();
    for (const k of [...this.selected]) if (!this.index.has(k)) this.selected.delete(k);
    if (this.caret && !this.index.has(this.caret)) this.caret = null;
    if (this.anchor && !this.index.has(this.anchor)) this.anchor = null;

    const names = new Map(p.assets.map((a) => [a.id, a.name ?? a.path.split(/[\\/]/).pop() ?? a.id]));
    const kinds = new Map(p.assets.map((a) => [a.id, a.type]));
    // The parts in timeline order: paragraphs, and the files not transcribed yet where they are.
    type Part = { block: number; start: number } | { todo: string; start: number };
    const parts: Part[] = this.doc.blocks.map((b, i) => ({ block: i, start: b.start }));
    for (const id of this.doc.untranscribed) {
      const start = Math.min(...p.clips.filter((c) => c.asset === id).map((c) => c.start));
      const at = parts.findIndex((x) => x.start > start + 1e-6);
      parts.splice(at < 0 ? parts.length : at, 0, { todo: id, start });
    }
    const runs = new Map<string, Run>();
    const sections = [...this.body.querySelectorAll<HTMLElement>(":scope > section.script-block")];
    for (const el of this.body.querySelectorAll(":scope > .script-empty")) (el.remove(), (moved = true));
    const fileTag = (assetId: string, tip: string) =>
      h(
        "span",
        { class: "script-tag", title: tip },
        inlineIcon(kinds.get(assetId) === "audio" ? "audio" : "film", 13),
        h("span", { class: "script-file" }, names.get(assetId) ?? assetId),
      );
    // How every token is drawn depends on these too.
    const look = this.view;
    const headed = new Set<string>();
    // Who speaks: a label before the first word of each turn (transcripts that say who speaks).
    this.turns = scriptTurns(p, this.doc);
    const turnAt = new Map(this.turns.map((turn) => [this.doc.tokens[turn.first].key, turn]));
    const people = [...new Set(this.turns.map((turn) => turn.person))];
    const whoSig = (turn: SpeakerTurn) => `${turn.speaker}=${turn.label}/${people.indexOf(turn.person)}`;
    parts.forEach((part, si) => {
      let sec = sections[si];
      if ("todo" in part) {
        if (!sec || sec.dataset.todo !== part.todo) {
          const fresh = h("section", { class: "script-block pending", "data-asset": part.todo, "data-todo": part.todo }, h("header", { class: "script-head" }), h("div", { class: "script-todo" }));
          if (sec) sec.replaceWith(fresh);
          else this.body.append(fresh);
          moved = true;
          sec = fresh;
        }
        sec.querySelector("header")!.replaceChildren(fileTag(part.todo, names.get(part.todo) ?? part.todo), h("span", { class: "script-at" }, fmtDuration(part.start)));
        this.paintTodo(sec, part.todo);
        return;
      }
      const b = this.doc.blocks[part.block];
      const want: Node[] = [];
      let lastClip: string | null = null;
      let i = 0;
      while (i < b.tokens.length) {
        const k0 = b.tokens[i];
        let j = i + 1;
        while (j < b.tokens.length && b.tokens[j].clipId === k0.clipId && b.tokens[j].cut === k0.cut) j++;
        const list = b.tokens.slice(i, j);
        const mark = !k0.cut && lastClip !== null && k0.clipId !== lastClip;
        if (!k0.cut) lastClip = k0.clipId;
        // A long struck stretch is one pill ("✂ 12.4 s removed"); a click shows its words.
        const collapse = k0.cut && !this.expanded.has(k0.key) && list.filter((k) => k.kind === "word").length >= COLLAPSE_WORDS;
        // How the run is drawn (the view, collapsed, the clip mark) and the suggestion marks of its words.
        const starts = list.filter((k) => turnAt.has(k.key));
        const drawn = `${look}${collapse ? "#" : ""}${mark ? "|" : ""}${starts.map((k) => `@${k.key}:${whoSig(turnAt.get(k.key)!)}`).join("")}`;
        const sugs = list.map((k) => this.sugSig(k.key));
        let run = this.reuseRun(this.runs.get(k0.key), drawn, list, sugs);
        if (!run) {
          const el = h("span", { class: "script-run" });
          if (mark) el.append(h("span", { class: "script-cutmark", "aria-hidden": "true" }, "|"));
          if (collapse) {
            if (starts.length) el.append(this.whoEl(turnAt.get(starts[0].key)!, people));
            const secs = Math.max(0, list[list.length - 1].srcEnd - list[0].srcStart);
            const pill = h("span", { class: "script-cutpill", "data-run": k0.key, "data-tip": t("script.removedTip") }, inlineIcon("razor", 11), t("script.removed", { s: fmtS(secs) }));
            el.append(pill, " ");
          } else
            for (const k of list) {
              const turn = turnAt.get(k.key);
              if (turn) el.append(this.whoEl(turn, people));
              if (k.br) el.append(this.breakEl(k));
              el.append(this.tokenEl(k), " ");
            }
          run = { el, keys: collapse ? [] : list.map((k) => k.key), head: drawn, toks: list, sugs };
          moved = true;
        }
        runs.set(k0.key, run);
        const { el: runEl, keys } = run;
        runEl.querySelectorAll<HTMLElement>(":scope > .w").forEach((el, n) => this.els.set(keys[n], el));
        want.push(run.el);
        i = j;
      }
      if (!sec || sec.dataset.asset !== b.assetId || sec.dataset.todo) {
        const fresh = h(
          "section",
          { class: "script-block", "data-asset": b.assetId },
          h("header", { class: "script-head" }),
          h("div", { class: "script-para" }, h("div", { class: "script-margin" }, h("span", { class: "script-grip", "aria-hidden": "true" }, inlineIcon("grip", 13)), h("span", { class: "script-at" })), h("p", { class: "script-text" })),
        );
        if (sec) sec.replaceWith(fresh);
        else this.body.append(fresh);
        moved = true;
        sec = fresh;
      }
      sec.dataset.block = String(part.block);
      const name = names.get(b.assetId) ?? b.assetId;
      const head: Node[] = [fileTag(b.assetId, t("script.dragBlock", { name }))];
      if (!headed.has(b.assetId)) {
        headed.add(b.assetId);
        // "· 3 passages" when only some passages of the file were chosen (S1b): the draft's, or the ones S1 applied (X15).
        const picks = this.ctx ? filePassages(this.ctx.journey, b.assetId) : 0;
        if (picks) head.push(h("span", { class: "script-passages" }, tn("script.filePassages", picks)));
        const redo = iconButton("refresh", t("script.retranscribeFile"), (e) => this.retranscribe(b.assetId, e.currentTarget as HTMLElement), { cls: "sm flat script-redo", data: { act: "text-retranscribe" } });
        redo.addEventListener("mousedown", (e) => e.stopPropagation());
        head.push(redo);
      }
      sec.querySelector("header")!.replaceChildren(...head);
      const grip = sec.querySelector<HTMLElement>(".script-grip")!;
      grip.dataset.tip = t("script.dragBlock", { name });
      sec.querySelector(".script-margin .script-at")!.textContent = fmtDuration(b.start);
      if (patchChildren(sec.querySelector("p")!, want)) moved = true;
    });
    for (const sec of sections.slice(parts.length)) (sec.remove(), (moved = true));
    this.runs = runs;
    if (!parts.length) {
      this.body.append(h("p", { class: "hint script-empty" }, t("script.empty")));
      // An empty timeline: the guided path starts from nothing (it closes Text mode).
      if (this.env.openJourney && !this.store.project?.clips.length) {
        const b = h("button", { type: "button", class: "script-empty script-journey", "data-act": "text-open-journey" }, inlineIcon("wand", 16), h("span", {}, t("journey.title")));
        b.onclick = () => this.env.openJourney?.();
        this.body.append(b);
      }
    }
    this.paintTop();
    if (moved) this.body.scrollTop = scroll;
    this.paintSelection();
    this.runFind(false);
    this.now = null;
    this.onTime();
    this.applyMemory();
    this.paintOffers();
  }

  /**
   * The run drawn before from the same first token, when it shows the same words
   * (keys, kinds, cut, breaks, suggestion marks, drawn the same way): kept as it is,
   * or, when only some texts changed (a correction, find and replace), with those
   * words drawn again in place; the other words stay the same elements (quick on
   * long texts). Null when it must be drawn again.
   */
  private reuseRun(run: Run | undefined, head: string, list: ScriptToken[], sugs: string[]): Run | null {
    if (!run || run.head !== head || run.toks.length !== list.length) return null;
    const changed: number[] = [];
    for (let i = 0; i < list.length; i++) {
      const a = run.toks[i];
      const b = list[i];
      if (a.key !== b.key || a.kind !== b.kind || !!a.cut !== !!b.cut || !!a.br !== !!b.br || run.sugs[i] !== sugs[i]) return null;
      if (a.text !== b.text || !!a.edited !== !!b.edited || a.said !== b.said) changed.push(i);
    }
    if (!run.keys.length) {
      // Collapsed into a pill: it shows the length of the stretch, not its words.
      const n = list.length - 1;
      if (changed.length || run.toks[0].srcStart !== list[0].srcStart || run.toks[n].srcEnd !== list[n].srcEnd) return null;
    } else if (changed.length) {
      const els = run.el.querySelectorAll<HTMLElement>(":scope > .w");
      if (els.length !== list.length) return null;
      for (const i of changed) els[i].replaceWith(this.tokenEl(list[i]));
    }
    run.toks = list;
    run.sugs = sugs;
    return run;
  }

  /** What a token's suggestion mark looks like now (part of its run's signature). */
  private sugSig(key: string): string {
    const m = this.sugs.get(key);
    return m ? `${m.kind}:${m.cut.id}:${m.cut.enabled ? 1 : 0}:${m.cut.note ?? ""}` : "-";
  }

  private tokenEl(k: ScriptToken): HTMLElement {
    const sug = !k.cut ? this.sugs.get(k.key) : undefined;
    const empty = k.kind !== "pause" && !k.text.trim();
    const spoken = this.view === "spoken";
    // "As spoken": the word as transcribed where the tidy-up rewrote or blanked it (not the person's own fixes).
    const said = spoken && k.kind !== "pause" && k.said !== undefined && !k.edited ? k.said : null;
    const cls = [
      "w",
      k.kind === "pause" ? "pause" : k.kind === "event" ? "event" : "",
      k.cut ? "cut" : "",
      k.edited ? "edited" : "",
      sug && k.kind !== "pause" ? "sug" : "",
      empty ? "hidden-word" : "",
      said !== null ? "said" : "",
    ]
      .filter(Boolean)
      .join(" ");
    const el = h("span", { class: cls, "data-k": k.key });
    if (sug) {
      // Pause pills keep their own classes: the mark is in data attributes.
      el.dataset.sug = sug.kind;
      el.dataset.sugOn = sug.cut.enabled ? "1" : "0";
    }
    if (k.kind === "pause") {
      el.append(inlineIcon("pause", 11), fmtS(Number.parseFloat(k.text)));
      el.dataset.tip = k.cut ? t("texto.pauseCut") : t("texto.pauseKept");
    } else {
      const text = said ?? k.text;
      const shown = k.kind === "event" && spoken && !/^[([]/.test(text.trim()) ? `(${text})` : text;
      el.textContent = shown.trim() ? shown : "·";
      if (k.cut) el.dataset.tip = t("texto.cutWord");
      else if (sug) el.dataset.tip = `${kindLabel(sug.kind)}${sug.cut.note ? ` · ${sug.cut.note}` : ""}`;
      else if (empty) el.dataset.tip = t("texto.hiddenWord");
    }
    if (sug && k.kind === "pause") el.dataset.tip = `${kindLabel(sug.kind)}${sug.cut.note ? ` · ${sug.cut.note}` : ""}`;
    return el;
  }

  /** The ↵ before a word that starts a caption phrase: a click takes the break away. */
  private breakEl(k: ScriptToken): HTMLElement {
    const el = h("span", { class: "script-br", "data-br": k.key, "data-tip": t("texto.breakTip") });
    el.append(inlineIcon("enter", 11));
    return el;
  }

  /** The turns of the script as drawn (who speaks where). */
  private turns: SpeakerTurn[] = [];

  /** The label before the first word of a turn: a dot in the person's colour and their name; a click opens its menu. */
  private whoEl(turn: SpeakerTurn, people: string[]): HTMLElement {
    const el = h("span", { class: "script-who", role: "button", tabindex: "0", "data-who": String(turn.first), "data-tip": t("script.whoTip") });
    el.dataset.person = String(people.indexOf(turn.person) % 6);
    el.append(h("i", {}), h("span", {}, turn.label));
    return el;
  }

  /** The speaker ids of a file's transcript. */
  private speakerIds(assetId: string): string[] {
    const ids = new Set<string>();
    for (const w of this.scripts.get(assetId)?.transcript.words ?? []) if (w.speaker) ids.add(w.speaker);
    return [...ids];
  }

  /** The menu of a person's label: rename, select all they say, join with another person of the file. */
  private whoMenu(anchor: HTMLElement, x: number, y: number): void {
    const turn = this.turns.find((x2) => x2.first === Number(anchor.dataset.who));
    const p = this.store.project;
    if (!turn || !p) return;
    const speech = personSpeech(this.doc, this.turns, turn.person);
    const ids = this.speakerIds(turn.assetId);
    const asset = p.assets.find((a) => a.id === turn.assetId);
    // The other people of the same file, once each.
    const others = new Map<string, string>();
    for (const id of ids) {
      const label = speakerLabel(asset, id);
      if (label !== turn.label && ![...others.values()].includes(label)) others.set(id, label);
    }
    openMenu(x, y, [
      { label: t("script.whoRename"), icon: "pencil", run: () => this.whoRename(turn) },
      {
        label: t("script.whoSelect"),
        icon: "select",
        key: speech.turns ? `${speech.turns} · ${fmtDuration(speech.seconds)}` : undefined,
        disabled: !speech.keys.length,
        run: () => {
          this.selected = new Set(speech.keys);
          this.caret = null;
          this.anchor = null;
          this.paintSelection();
          // The keys (Delete, Ctrl+C) act on the selection right away.
          this.root.focus({ preventScroll: true });
        },
      },
      "-",
      ...[...others].map(([id, label]) => ({
        label: t("script.whoMerge", { name: label }),
        icon: "join",
        run: () => {
          const now = this.store.project;
          if (now) this.store.apply(mergeSpeakers(now, turn.assetId, turn.speaker, id, ids));
        },
      })),
    ]);
  }

  /** Renames a person: a small field over the label (Enter keeps it, Esc leaves it; empty: back to "Person N"). */
  private whoRename(turn: SpeakerTurn): void {
    const anchor = this.body.querySelector<HTMLElement>(`.script-who[data-who="${turn.first}"]`);
    if (!anchor) return;
    this.closePops();
    const input = h("input", { type: "text", class: "script-who-name", maxLength: 60, value: turn.label, "aria-label": t("script.whoRename") }) as HTMLInputElement;
    const pop = h("div", { class: "rev-pop script-who-pop", role: "dialog" }, input);
    document.body.append(pop);
    const r = anchor.getBoundingClientRect();
    Object.assign(pop.style, { left: `${Math.max(8, Math.min(r.left, window.innerWidth - pop.offsetWidth - 8))}px`, top: `${r.bottom + 4}px` });
    let done = false;
    const keep = () => {
      if (done) return;
      done = true;
      const now = this.store.project;
      const name = input.value.trim();
      this.closePops();
      // The default label typed back is no name.
      if (now) this.store.apply(renameSpeaker(now, turn.assetId, turn.speaker, name === speakerLabel(undefined, turn.speaker) ? "" : name, this.speakerIds(turn.assetId)));
    };
    input.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Enter") keep();
      else if (e.key === "Escape") this.closePops();
    });
    const off = (ev: MouseEvent) => {
      if (!pop.contains(ev.target as Node)) keep();
    };
    let open = true;
    setTimeout(() => open && document.addEventListener("mousedown", off, true));
    this.popOff = () => {
      open = false;
      done = true;
      document.removeEventListener("mousedown", off, true);
      pop.remove();
    };
    input.focus();
    input.select();
  }

  /** Row 1's state: the pause threshold, the suggestions count and the length. */
  private paintTop(): void {
    this.pauseBtn.replaceChildren(inlineIcon("pause", 14), h("span", {}, t("script.cutPausesOver", { n: fmtN(this.pauseCut()) })));
    const hide = this.row1.querySelector<HTMLElement>('[data-act="cut-hide"]');
    if (hide) {
      const p = this.store.project;
      const on = !!p && cutsHidden(p, this.sources);
      hide.classList.toggle("on", on);
      hide.setAttribute("aria-pressed", String(on));
    }
    this.paintMoreBtn();
    this.lengthEl.replaceChildren(`${t("script.length")} `, h("strong", {}, fmtDuration(this.length())));
    this.paintSide();
  }

  /** The edit's length, as the timeline counts it. */
  private length(): number {
    const p = this.store.project;
    let len = p?.duration ?? 0;
    if (p) {
      for (const c of p.clips) {
        try {
          len = Math.max(len, c.start + lengthOf(c, this.sources, p.assets));
        } catch {
          /* a clip whose file is not known yet */
        }
      }
      for (const it of p.subtitles.items) len = Math.max(len, it.end);
    }
    return len;
  }

  /**
   * The Cut tab's tools, always in view (no menu): Suggest cuts, Fit to a length, Hide
   * the cuts (on/off) and Key words. Icons; the name and what each does in its tooltip.
   */
  private cutTools(): HTMLElement {
    const tool = (act: string, icon: string, label: string, tip: string, run: () => void, pressed?: boolean) => {
      const b = h(
        "button",
        { type: "button", class: `btn te-btn te-ico${pressed ? " on" : ""}`, "data-act": act, "data-tip": `${label}\n${tip}`, "aria-label": label, ...(pressed !== undefined ? { "aria-pressed": String(pressed) } : {}) },
        inlineIcon(icon, 16),
      );
      b.addEventListener("mousedown", (e) => e.preventDefault());
      b.onclick = run;
      return b;
    };
    const p = this.store.project;
    const hidden = !!p && cutsHidden(p, this.sources);
    return h(
      "div",
      { class: "te-tools-cut", role: "group" },
      tool("cut-suggest", "wand", t("textMore.cuts"), t("textMore.cutsTip"), () => this.ctx?.go("cuts", { alone: true })),
      tool("cut-fit", "stopwatch", t("textMore.fit"), t("textMore.fitTip"), () => this.ctx?.go("cuts", { alone: true, level: "summary" })),
      tool("cut-hide", "zoomIn", t("textMore.jumps"), t("textMore.jumpsTip"), () => this.toggleHideCuts(), hidden),
      tool("cut-keywords", "star", t("textMore.keywords"), t("textMore.keywordsTip"), () => {
        this.setTab("captions");
        this.capLines?.toolbar().querySelector<HTMLButtonElement>('[data-act="capl-keywords"]')?.click();
      }),
    );
  }

  /** "Hide the cuts": on (alternating zoom on the cuts made by text, kept on for the next cuts) or off, one undo. */
  private toggleHideCuts(): void {
    const p = this.store.project;
    if (!p) return;
    const on = cutsHidden(p, this.sources);
    setTextPrefs({ jumpZoom: !on });
    const next = on ? removeJumpZoom(p) : applyJumpZoom(p, this.sources);
    if (next !== p && !this.store.apply(next)) this.env.message(t("script.editFailed"), "error");
    this.paintRow1();
  }

  private paintMoreBtn(): void {
    const on = !!this.more?.isOpen;
    this.moreBtn.classList.toggle("on", on);
    this.moreBtn.setAttribute("aria-expanded", String(on));
    this.moreBtn.replaceChildren(inlineIcon("chevronDown", 14), h("span", {}, t("script.more")));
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
        h("span", { class: "script-pct" }, [`${pct}%`, job.status === "running" ? leftText(job.left) : ""].filter(Boolean).join(" · ")),
        iconButton("close", t("common.cancel"), () => void api.cancel(job.id), { cls: "sm flat" }),
      );
      return;
    }
    const go = h("button", { class: "btn sm primary script-todo-go", "data-act": "script-transcribe", "data-asset": assetId, onclick: () => void this.transcribe([assetId]) }, inlineIcon("transcript", 14), t("script.transcribe"));
    const choice = this.choosing.get(assetId);
    if (choice) box.replaceChildren(choice);
    else if (job?.status === "error") {
      box.replaceChildren(h("span", { class: "script-error" }, job.error ?? t("transcription.failed")), go, iconButton("settings", t("transcription.openSettings"), () => this.settings(), { cls: "sm flat" }));
    } else box.replaceChildren(go);
  }

  private paintSelection(): void {
    // The cursor never sits on what the view does not draw (Clean hides sound events and blanked words).
    if (this.caret) this.caret = this.drawnKey(this.caret);
    // Only the words that had a mark or get one (not every word of a long text).
    const marked = new Set<HTMLElement>();
    for (const k of this.selected) {
      const el = this.els.get(k);
      if (el) marked.add(el);
    }
    const caretEl = this.caret && !this.selected.size ? this.els.get(this.caret) : undefined;
    if (caretEl) marked.add(caretEl);
    for (const el of this.marked) if (!marked.has(el)) el.classList.remove("sel", "caret");
    for (const el of marked) {
      el.classList.toggle("sel", this.selected.has(el.dataset.k!));
      el.classList.toggle("caret", el === caretEl);
    }
    this.marked = marked;
    for (const pill of this.body.querySelectorAll<HTMLElement>(".script-cutpill")) {
      const i = this.index.get(pill.dataset.run!);
      pill.classList.toggle("sel", i !== undefined && this.selected.has(pill.dataset.run!));
    }
    const n = this.selected.size;
    const tokens = this.selTokens();
    const played = tokens.filter((x) => !x.cut);
    const cut = tokens.filter((x) => x.cut);
    const canPaste = this.clipboard.length > 0 && !!(this.caret ?? tokens[0]?.key);
    // E1.2: the row never changes; what does not apply now is dimmed.
    const on: Record<string, boolean> = {
      "sel-listen": n > 0,
      "script-delete": played.length > 0,
      "script-restore": cut.length > 0,
      "script-copy": played.length > 0,
      "script-cutsel": played.length > 0,
      "script-paste": canPaste,
      "text-correct": this.fixable() !== null,
    };
    for (const [act, b] of this.selBtns) b.disabled = !on[act];
    // The floating bar: only the two most used, right above the selection.
    this.bar.hidden = !n;
    if (n) {
      const remove = h("button", { type: "button", class: "btn sm primary te-float-remove", "data-act": "sel-float-delete", "data-tip": t("script.deleteTip"), disabled: played.length ? undefined : true }, inlineIcon("trash", 14), h("span", {}, t("script.remove")), h("kbd", { class: "te-key" }, "Del"));
      remove.onclick = () => (this.deleteSel(), this.root.focus({ preventScroll: true }));
      const listen = h("button", { type: "button", class: "btn sm te-float-listen", "data-act": "sel-float-listen", "data-tip": t("script.listenTip") }, inlineIcon("play", 14), h("span", {}, t("script.listen")));
      listen.onclick = () => (this.listenSel(), this.root.focus({ preventScroll: true }));
      this.bar.replaceChildren(remove, listen);
      this.placeBar();
    } else this.bar.replaceChildren();
    this.paintChips();
    this.syncTimelineSelection(played);
  }

  /** The floating bar sits right above the first selected word (below it when that is off the top). */
  private placeBar(): void {
    if (this.bar.hidden) return;
    const sel = this.selTokens();
    const first = sel.map((k) => this.els.get(k.key)).find((el) => el && el.offsetParent);
    const last = [...sel].reverse().map((k) => this.els.get(k.key)).find((el) => el && el.offsetParent);
    if (!first || !last) {
      this.bar.style.visibility = "hidden";
      return;
    }
    const root = this.root.getBoundingClientRect();
    const body = this.body.getBoundingClientRect();
    const r = first.getBoundingClientRect();
    const bh = this.bar.offsetHeight || 36;
    const bw = this.bar.offsetWidth || 200;
    let top = r.top - bh - 6;
    if (top < body.top + 2) top = last.getBoundingClientRect().bottom + 6;
    const left = Math.max(root.left + 8, Math.min(r.left, root.right - bw - 8));
    this.bar.style.visibility = r.bottom < body.top || r.top > body.bottom ? "hidden" : "";
    this.bar.style.left = `${left - root.left}px`;
    this.bar.style.top = `${top - root.top}px`;
  }

  /** The selected tokens in reading order. */
  private selTokens(): ScriptToken[] {
    return [...this.selected]
      .map((k) => this.token(k))
      .filter((x): x is ScriptToken => !!x)
      .sort((a, b) => this.index.get(a.key)! - this.index.get(b.key)!);
  }

  /** "Fix word": the first word of one unbroken selected stretch that has words (null when it does not apply). */
  private fixable(): string | null {
    const sel = this.selTokens();
    const words = sel.filter((k) => k.wordId !== undefined && k.kind !== "pause");
    if (!words.length) return null;
    const i = this.index.get(sel[0].key)!;
    const j = this.index.get(sel[sel.length - 1].key)!;
    return j - i + 1 === sel.length ? words[0].key : null;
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
  async transcribe(ids: string[], force = false, anchor?: HTMLElement): Promise<void> {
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
      const r = (anchor ?? this.root).getBoundingClientRect();
      Object.assign(pop.style, { left: `${Math.max(8, Math.min(r.left, window.innerWidth - 370))}px`, top: `${anchor ? r.bottom + 4 : r.top + 8}px` });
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

  /** "Transcribe again" (the button on a file's header). */
  private retranscribe(assetId: string, anchor: HTMLElement): void {
    const name = this.store.project.assets.find((a) => a.id === assetId)?.name ?? assetId;
    if (!confirm(t("texto.retranscribeConfirm", { name }))) return;
    void this.transcribe([assetId], true, anchor);
  }

  /**
   * The look of captions made here: animated ("Highlight") unless the project already chose one;
   * `keepLook` when the look is the person's (D2), which may be "no animation".
   */
  private applyCaptions(next: ReturnType<typeof captionsFromScript>, o: { keepLook?: boolean } = {}): void {
    if (next === this.store.project) return;
    if (!o.keepLook && next.subtitles.style.animation === "none") next.subtitles.style.animation = "palavra";
    next.subtitles.hidden = false;
    if (this.store.apply(next)) this.env.message(t("texto.captionsMade"), "info");
  }

  /** Captions from the text of every speech clip (one undo). The journey's Captions step makes them; tests and automation call this. */
  makeCaptions(): void {
    const p = this.store.project;
    this.applyCaptions(captionsFromScript(p, this.sources, buildScript(p, this.sources, this.scripts)));
  }

  /** "Cut pauses > N s": the threshold (the last one chosen anywhere, D1) and "Cut N pauses", one undo. */
  private pauseMenu(e: MouseEvent): void {
    if (document.querySelector(".script-pop.te-pause-pop")) return this.closePops();
    this.closePops();
    const anchor = e.currentTarget as HTMLElement;
    const pauses = () => this.doc.tokens.filter((k) => k.kind === "pause" && !k.cut && k.end - k.start >= this.pauseCut() - 1e-6).map((k) => k.key);
    const cutAll = h("button", { class: "btn sm primary", "data-act": "text-cut-pauses" });
    const paint = () => {
      const n = pauses().length;
      cutAll.textContent = tn("texto.cutPauses", n);
      cutAll.disabled = !n;
    };
    const set = (v: number, save: boolean) => {
      const next = v;
      if (save) setTextPrefs({ pauseCut: next });
      if (next === this.pausePreview) return;
      this.pausePreview = next;
      this.render();
    };
    // While it is open the text shows the pauses the button would cut.
    this.pausePreview = this.pauseCut();
    this.render();
    const scrub = pauseCombo(this.pausePreview, (v) => (set(v, true), paint()), { act: "text-pause-min" });
    cutAll.onclick = () => {
      const keys = pauses();
      this.closePops();
      if (keys.length) this.edit((p, s) => deleteTokens(p, s, this.doc, keys, this.scripts));
    };
    paint();
    const pop = h("div", { class: "script-pop te-pause-pop", role: "dialog" }, h("label", { class: "f" }, h("span", {}, t("texto.pausesOver")), scrub), cutAll);
    document.body.append(pop);
    const r = anchor.getBoundingClientRect();
    Object.assign(pop.style, { left: `${Math.max(8, r.left)}px`, top: `${r.bottom + 4}px` });
    const off = (ev: MouseEvent) => {
      if (pop.contains(ev.target as Node) || anchor.contains(ev.target as Node)) return;
      this.closePops();
    };
    // Closed before the listener is on (Esc at once, a redraw): it must never be added then, or it
    // would stay and close every later popover at the press, before its buttons get the click.
    let open = true;
    setTimeout(() => open && document.addEventListener("mousedown", off, true));
    this.popOff = () => {
      open = false;
      document.removeEventListener("mousedown", off, true);
      pop.remove();
      this.pausePreview = null;
      this.render();
      this.paintTop();
    };
  }

  /** Closes the open popover (pause threshold, suggestion), if any. */
  private closePops(): void {
    const off = this.popOff;
    this.popOff = null;
    off?.();
  }
  private popOff: (() => void) | null = null;

  // ------------------------------------------------------------ playhead

  /** The playhead moved: highlight the word being said (and keep it in view while following). */
  onTime(): void {
    if (!this.visible) return;
    const k = tokenAt(this.doc, this.env.time());
    const key = k?.key ?? null;
    if (key === this.now) return;
    if (this.now) this.els.get(this.now)?.classList.remove("now");
    this.now = key;
    const el = key ? this.els.get(key) : undefined;
    if (!el) return;
    el.classList.add("now");
    if (this.follow && !this.drag && !this.editing && this.env.playing()) this.keepInView(el);
  }

  private keepInView(el: HTMLElement, center = false): void {
    const b = this.body.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    if (center || r.top < b.top + 8 || r.bottom > b.bottom - 8) this.body.scrollTop += r.top - b.top - b.height / 3;
  }

  /** A caption picked on the timeline (or the preview): its words come into view. */
  private followSelection(): void {
    const sel = this.store.selection;
    if (!this.visible || sel?.kind !== "subtitle") return;
    const it = this.store.project.subtitles.items[sel.index];
    if (!it) return;
    const k = tokenAt(this.doc, it.start + 1e-3) ?? this.doc.tokens.find((x) => !x.cut && x.start >= it.start - 1e-3);
    const el = k && this.els.get(k.key);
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

  private runFind(jump: boolean): void {
    for (const ks of this.hits) for (const k of ks) this.els.get(k)?.classList.remove("hit", "cur");
    const q = this.find.value;
    this.hits = q.trim() ? searchScript(this.doc, q) : [];
    for (const ks of this.hits) for (const k of ks) this.els.get(k)?.classList.add("hit");
    this.replaceBtn.textContent = tn("texto.replaceAll", this.hits.length);
    this.replaceBtn.disabled = !this.hits.length;
    if (!this.hits.length) {
      this.hitIndex = -1;
      this.count.textContent = q.trim() ? t("script.findNone") : "";
      return;
    }
    if (jump || this.hitIndex >= this.hits.length || this.hitIndex < 0) this.hitIndex = jump ? this.firstHitAfterPlayhead() : 0;
    this.showHit(jump);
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
    for (const ks of this.hits) for (const k of ks) this.els.get(k)?.classList.remove("cur");
    const ks = this.hits[this.hitIndex];
    for (const k of ks) this.els.get(k)?.classList.add("cur");
    this.count.textContent = t("script.findCount", { i: this.hitIndex + 1, n: this.hits.length });
    if (!go) return;
    const el = this.els.get(ks[0]);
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
    const el = this.els.get(key);
    if (!k || !el || k.wordId === undefined) return;
    this.stopEditing(false);
    const input = h("input", { class: "script-edit", value: k.text, spellcheck: true, "data-tip": t("texto.correctHint") });
    // The width grows in steps of a few characters, at the next frame: a long text is not laid out again on every key.
    const width = (n: number) => `${Math.ceil((n + 2) / WIDTH_STEP) * WIDTH_STEP}ch`;
    input.style.width = width(k.text.length);
    let frame = 0;
    input.addEventListener("input", () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const w = width(input.value.length);
        if (input.style.width !== w) input.style.width = w;
      });
    });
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
    // Its own layout and paint (a fixed height): a key typed in it does not lay out the whole text again.
    // Contained, it has no baseline of its own: it is put back where it sat on the line.
    const top = input.getBoundingClientRect().top;
    input.style.height = `${input.offsetHeight}px`;
    input.style.contain = "strict";
    const shift = input.getBoundingClientRect().top - top;
    if (Math.abs(shift) > 0.5) input.style.verticalAlign = `${shift}px`;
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
    const restore = () => {
      if (!el || !k || !el.contains(ed.input)) return;
      el.classList.remove("editing");
      el.textContent = k.text.trim() ? k.text : "·";
    };
    if (!save || !k || ed.input.value.trim() === k.text.trim()) return restore();
    // The render the correction brings draws the word again (only that word); nothing is
    // changed before it, so the long text is laid out once.
    const p = this.store.project;
    const next = correctWords(p, this.doc, this.scripts, [[ed.key, ed.input.value]]);
    if (next !== p) this.store.apply(next);
    // Not drawn again (refused, or the screen is hidden): the word as it was until the next render.
    restore();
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

  /**
   * The word nearest a point, for a selection being dragged: the word under it, else on its
   * line the nearest one (between two words, past the end of a line), else the nearest line
   * of the paragraph under it (or of the nearest paragraph: between two, above or below the text).
   */
  private keyNear(x: number, y: number): string | null {
    const hit = document.elementFromPoint(x, y);
    const direct = hit?.closest<HTMLElement>(".w[data-k]");
    if (direct && this.body.contains(direct)) return direct.dataset.k ?? null;
    const secs = this.sections();
    if (!secs.length) return null;
    let sec = hit?.closest<HTMLElement>("section.script-block:not(.pending)") ?? null;
    if (!sec || !this.body.contains(sec)) {
      let best = Infinity;
      for (const s of secs) {
        const r = s.getBoundingClientRect();
        const d = y < r.top ? r.top - y : y > r.bottom ? y - r.bottom : 0;
        if (d < best) (best = d), (sec = s);
      }
    }
    let key: string | null = null;
    let best = Infinity;
    for (const w of sec!.querySelectorAll<HTMLElement>(".script-text .w[data-k]")) {
      const r = w.getBoundingClientRect();
      if (!r.height) continue;
      const dy = y < r.top ? r.top - y : y > r.bottom ? y - r.bottom : 0;
      const dx = x < r.left ? r.left - x : x > r.right ? x - r.right : 0;
      // Same line first (any distance across), then the nearest line.
      const score = dy * 10000 + dx;
      if (score < best) (best = score), (key = w.dataset.k ?? null);
    }
    return key;
  }

  /** The scrolling box of the text. */
  private scroller(): HTMLElement {
    for (let el: HTMLElement | null = this.body; el; el = el.parentElement) {
      const o = getComputedStyle(el).overflowY;
      if ((o === "auto" || o === "scroll") && el.scrollHeight > el.clientHeight) return el;
    }
    return this.body;
  }

  /** While a selection is dragged near the text's top or bottom edge, the text scrolls and the selection follows. */
  private edgeTick(): void {
    this.edgeScroll = 0;
    const d = this.drag;
    if (!d || !d.moved || (d.mode !== "select" && d.mode !== "add") || d.py === undefined || d.px === undefined) return;
    const box = this.scroller();
    const r = box.getBoundingClientRect();
    const EDGE = 36;
    const v = d.py < r.top + EDGE ? -(r.top + EDGE - d.py) : d.py > r.bottom - EDGE ? d.py - (r.bottom - EDGE) : 0;
    if (!v) return;
    const before = box.scrollTop;
    box.scrollTop += Math.sign(v) * Math.min(28, 4 + Math.abs(v) / 2);
    if (box.scrollTop !== before) {
      const key = this.keyNear(d.px, Math.min(r.bottom - 2, Math.max(r.top + 2, d.py)));
      if (key) {
        this.anchor = d.from;
        this.selectRange(d.from, key, d.mode === "add" ? d.base : undefined);
      }
    }
    this.edgeScroll = requestAnimationFrame(() => this.edgeTick());
  }

  private onDown(e: MouseEvent): void {
    // A third click (the paragraph) or any new click: the double click's correction does not open.
    if (this.fixTimer) {
      clearTimeout(this.fixTimer);
      this.fixTimer = 0;
    }
    if (e.button !== 0) return;
    const target = e.target as Element | null;
    if (target?.closest?.(".script-edit, .script-todo, .script-redo")) return;
    const who = target?.closest?.<HTMLElement>(".script-who");
    if (who) {
      e.preventDefault();
      const r = who.getBoundingClientRect();
      this.whoMenu(who, r.left, r.bottom + 4);
      return;
    }
    const handle = target?.closest?.(".script-tag, .script-grip");
    if (handle) {
      e.preventDefault();
      const sec = handle.closest<HTMLElement>("section.script-block");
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
    const pill = target?.closest?.<HTMLElement>(".script-cutpill");
    if (pill && !e.shiftKey) {
      // A collapsed struck stretch: its words show (and can be selected to restore).
      e.preventDefault();
      this.root.focus({ preventScroll: true });
      this.expanded.add(pill.dataset.run!);
      this.render();
      return;
    }
    const key = this.keyAt(e);
    this.root.focus({ preventScroll: true });
    if (!key) {
      if (!e.shiftKey && !e.ctrlKey && !e.metaKey) this.clearSelection();
      // Pressed between words, past a line's end or beside the text: a drag from there selects from the nearest word.
      const near = target && this.body.contains(target) && !e.shiftKey && !e.ctrlKey && !e.metaKey ? this.keyNear(e.clientX, e.clientY) : null;
      if (near) {
        e.preventDefault();
        this.drag = { mode: "select", from: near, x: e.clientX, y: e.clientY, moved: false, gap: true };
      }
      return;
    }
    e.preventDefault();
    // Triple click: the paragraph.
    if (e.detail >= 3) {
      const k = this.token(key);
      const b = k && this.doc.blocks.find((x) => x.tokens.includes(k));
      if (b?.tokens.length) {
        this.anchor = b.tokens[0].key;
        this.selectRange(b.tokens[0].key, b.tokens[b.tokens.length - 1].key);
      }
      this.drag = null;
      return;
    }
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

  /** Double click: the word is selected and opens for correcting its text in place (as "Fix word" or F2). */
  private onDouble(e: MouseEvent): void {
    const key = this.keyAt(e);
    const k = key ? this.token(key) : undefined;
    if (!k) return;
    e.preventDefault();
    this.anchor = k.key;
    this.selectRange(k.key, k.key);
    if (k.kind === "pause" || k.wordId === undefined) return;
    // Opened once a third click (the paragraph) can no longer come.
    if (this.fixTimer) clearTimeout(this.fixTimer);
    this.fixTimer = window.setTimeout(() => {
      this.fixTimer = 0;
      if (this.selected.size === 1 && this.selected.has(k.key)) this.startEditing(k.key);
    }, DOUBLE_FIX_DELAY);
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
    if (d.mode === "select" || d.mode === "add") {
      // The nearest word, not only the one under the pointer: the gaps between words and
      // lines, a line's end and the margins never stop the selection.
      d.px = e.clientX;
      d.py = e.clientY;
      const key = this.keyNear(e.clientX, e.clientY);
      if (key) {
        this.anchor = d.from;
        this.selectRange(d.from, key, d.mode === "add" ? d.base : undefined);
      }
      if (!this.edgeScroll) this.edgeScroll = requestAnimationFrame(() => this.edgeTick());
      return;
    }
    const key = this.keyAt(e);
    this.root.classList.add("moving");
    for (const el of this.body.querySelectorAll(".drop-before, .drop-after")) el.classList.remove("drop-before", "drop-after");
    d.target = undefined;
    if (!key || this.selected.has(key)) return;
    const el = this.els.get(key)!;
    const r = el.getBoundingClientRect();
    const before = e.clientX < r.left + r.width / 2;
    el.classList.add(before ? "drop-before" : "drop-after");
    d.target = { key, before };
  }

  private onUp(e: MouseEvent): void {
    if (this.blockDrag) return this.onBlockUp();
    const d = this.drag;
    if (!d) return;
    this.drag = null;
    if (this.edgeScroll) cancelAnimationFrame(this.edgeScroll);
    this.edgeScroll = 0;
    this.root.classList.remove("moving");
    for (const el of this.body.querySelectorAll(".drop-before, .drop-after")) el.classList.remove("drop-before", "drop-after");
    if (!d.moved && d.mode === "add") {
      if (this.selected.has(d.from)) this.selected.delete(d.from);
      else this.selected.add(d.from);
      this.anchor = d.from;
      this.caret = null;
      this.paintSelection();
      return;
    }
    // A click between words only cleared the selection.
    if (!d.moved && d.gap) return;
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
    const sug = !k.cut ? this.sugs.get(key) : undefined;
    if (k.kind === "pause") {
      this.selected.clear();
      if (sug) return this.sugPop(sug.cut, this.els.get(key));
      if (k.cut) this.edit((p, s) => restoreTokens(p, s, this.doc, [key], this.scripts));
      else this.edit((p, s) => deleteTokens(p, s, this.doc, [key], this.scripts));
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
    // A pending suggestion: the same popover as the review (reason, listen, remove or dismiss).
    if (sug) this.sugPop(sug.cut, this.els.get(key));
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
    if (dir === "left" || dir === "right") {
      // The next token the view draws (Clean hides sound events and blanked words); none: stay.
      const d = dir === "left" ? -1 : 1;
      for (let j = i + d; j >= 0 && j < tokens.length; j += d) if (this.drawn(tokens[j])) return tokens[j].key;
      return key;
    }
    const from = this.els.get(key)?.getBoundingClientRect();
    if (!from) return null;
    const d = dir === "up" ? -1 : 1;
    let best: { key: string; dy: number; dx: number } | null = null;
    // Neighbours only: lines hold far fewer than this many words.
    for (let j = i + d, n = 0; j >= 0 && j < tokens.length && n < 400; j += d, n++) {
      if (!this.drawn(tokens[j])) continue;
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

  /** `key`, or the nearest token after it the view draws (else before it): where the cursor may sit. */
  private drawnKey(key: string): string {
    const i = this.index.get(key);
    const tokens = this.doc.tokens;
    if (i === undefined || this.drawn(tokens[i])) return key;
    for (let j = i + 1; j < tokens.length; j++) if (this.drawn(tokens[j])) return tokens[j].key;
    for (let j = i - 1; j >= 0; j--) if (this.drawn(tokens[j])) return tokens[j].key;
    return key;
  }

  /** Whether the current view draws this token (Clean hides sound events and blanked words with CSS). */
  private drawn(k: ScriptToken): boolean {
    if (this.view === "spoken" || k.kind === "pause") return true;
    return k.kind !== "event" && !!k.text.trim();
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
    const to = from ? (keys.length && (dir === "left" || dir === "right") ? from : this.stepFrom(from, dir)) : this.doc.tokens.find((k) => !k.cut && this.drawn(k))?.key;
    if (!to) return;
    this.selected.clear();
    this.caret = this.anchor = to;
    this.paintSelection();
    this.keepVisible(to);
    const k = this.token(to);
    if (k && !k.cut) this.env.seek(k.start);
  }

  private keepVisible(key: string): void {
    const el = this.els.get(key);
    if (!el) return;
    const b = this.body.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    if (r.top < b.top + 4) this.body.scrollTop -= b.top + 4 - r.top;
    else if (r.bottom > b.bottom - 4) this.body.scrollTop += r.bottom - b.bottom + 4;
  }

  // ------------------------------------------------------------ edits

  private played(): string[] {
    return [...this.selected].filter((k) => this.token(k)?.cut === false);
  }

  private edit(fn: (p: NonNullable<EditorStore["project"]>, s: Map<string, SourceInfo>) => NonNullable<EditorStore["project"]>): void {
    const p = this.store.project;
    if (!p) return;
    let next = fn(p, this.sources);
    if (next === p) return;
    if (cutsHidden(p, this.sources)) next = applyJumpZoom(next, this.sources);
    this.selected.clear();
    this.anchor = null;
    if (!this.store.apply(next)) this.env.message(t("script.editFailed"), "error");
  }

  private deleteSel(): void {
    const keys = this.played();
    if (!keys.length) return;
    // The playhead goes where the deleted words were: what comes after them now starts there.
    const at = this.token(keys.sort((a, b) => this.index.get(a)! - this.index.get(b)!)[0])?.start;
    this.edit((p, s) => deleteTokens(p, s, this.doc, keys, this.scripts));
    if (at !== undefined) this.env.seek(at);
  }

  /** "Listen": plays the selection and stops at its end (struck words alone: around where they were). */
  private listenSel(): void {
    const sel = this.selTokens();
    if (!sel.length || !this.ctx) return;
    const played = sel.filter((k) => !k.cut);
    if (played.length) playStretch(this.ctx.playback, played[0].start, played[played.length - 1].end);
    else playStretch(this.ctx.playback, Math.max(0, sel[0].start - 1), sel[0].start + 1);
  }

  /** "Fix word": the first word of the selection, corrected in place. */
  private fixWord(): void {
    const key = this.fixable();
    if (key) this.startEditing(key);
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
    if (cut) this.edit((q, s) => deleteTokens(q, s, this.doc, keys, this.scripts));
    else this.paintSelection();
  }

  private paste(): void {
    const target = this.caret ?? [...this.selected][0];
    if (!this.clipboard.length || !target) return;
    const segs = this.clipboard;
    this.edit((p, s) => pasteSegments(p, s, this.doc, segs, target, true));
  }

  // ------------------------------------------------------------ tabs, view, More actions

  /** E1 Cut | E2 Captions. `at` selects a caption of the list (E4 "Open in Text"). */
  private setTab(tab: "cut" | "captions", at?: { index?: number }): void {
    this.tab = tab;
    const caps = tab === "captions";
    this.root.classList.toggle("tab-captions", caps);
    this.body.hidden = caps;
    this.capHost.hidden = !caps;
    if (caps) {
      this.closePops();
      this.clearSelection();
      if (!this.capLines && this.ctx) {
        try {
          this.capLines = new CaptionLines(this.capHost, this.store, this.ctx);
        } catch (e) {
          console.warn(e);
          this.capLines = null;
        }
      }
      let row: HTMLElement | null = null;
      try {
        row = this.capLines?.toolbar() ?? null;
      } catch {
        row = null;
      }
      this.tools.replaceChildren(this.row1, h("div", { class: "te-row te-caprow", role: "toolbar" }, row ?? ""));
      try {
        this.capLines?.show(at);
      } catch (e) {
        console.warn(e);
      }
    } else {
      try {
        this.capLines?.hide();
      } catch {
        /* not built yet */
      }
      this.tools.replaceChildren(this.row1, this.row2);
    }
    this.paintRow1();
    this.paintChips();
    this.paintOffers();
    this.paintFooter();
  }

  /**
   * The way out: one green Finish that leaves for the timeline (the shell draws a footer
   * that is only Finish as the top bar's button). On the Cut tab, with
   * proposed cuts struck, it says how many go and removes them first (one undo), so no
   * struck cut is ever dropped silently ("Remove N" above the text does the same).
   */
  private paintFooter(): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const n = this.tab === "cut" ? this.sugList.filter((c) => c.enabled).length : 0;
    // From Edit with AI (11.5) the one way out goes back to it, applying what is struck (ctx.finish does both).
    if (ctx.ai()) {
      ctx.setFooter({
        next: { step: t("journey.textEditor.back"), what: n ? tn("textCuts.applies", n) : "", finish: true, onClick: () => ctx.finish() },
      });
      return;
    }
    ctx.setFooter({
      next: {
        step: n ? t("textShell.finishEdit") : t("textShell.finish"),
        what: n ? tn("textCuts.applies", n) : "",
        finish: true,
        onClick: () => {
          if (n) this.applySugs();
          ctx.finish();
        },
      },
    });
  }

  /**
   * "Translate" (the Text step): the captions' language, as in Sources and the Captions tab.
   * The text stays as spoken (the cuts follow the speech); the captions are translated.
   */
  private translateButton(): HTMLElement {
    const lang = this.store.project?.subtitles.language;
    const b = h(
      "button",
      { type: "button", class: `btn te-btn${lang ? " on" : ""}`, "data-act": "text-translate", "data-tip": t("textCaptions.translateStepTip"), disabled: !!this.trRun },
      inlineIcon("globe", 14),
      h("span", {}, lang ? translateLabel(lang) : t("textCaptions.translate")),
    );
    b.addEventListener("mousedown", (e) => e.preventDefault());
    b.onclick = () => {
      const ctx = this.ctx;
      if (!ctx || this.trRun) return;
      openTranslateMenu(b, {
        spoken: spokenLanguage(ctx.scripts()),
        current: this.store.project.subtitles.language ?? "",
        pick: (code) => {
          this.trRun = setCaptionsLanguage({ ctx, store: this.store, language: code, header: this.trHead, onEnd: () => ((this.trRun = null), this.paintRow1()) });
          this.paintRow1();
        },
      });
    };
    return b;
  }

  /** Clean | As spoken: only how the text is drawn; the project does not change. Remembered. */
  private setView(view: "clean" | "spoken"): void {
    if (view === this.view) return;
    this.view = view;
    setTextPrefs({ view });
    this.root.classList.remove("view-clean", "view-spoken");
    this.root.classList.add(`view-${view}`);
    this.render();
    this.paintRow1();
  }

  private openMore(view: "menu" | "highlights"): void {
    const more = this.more;
    if (!more) return;
    this.closePops();
    if (view === "highlights") more.highlights();
    else more.open();
    this.root.classList.add("more-open");
    this.tools.classList.add("more-open");
    this.bar.hidden = true;
    this.paintMoreBtn();
    this.paintChips();
  }

  private moreClosed(): void {
    this.root.classList.remove("more-open");
    this.tools.classList.remove("more-open");
    this.paintMoreBtn();
    this.paintSelection();
    this.root.focus({ preventScroll: true });
  }

  // ------------------------------------------------------------ suggestions (E1.3, E1.5)

  /**
   * The pending suggestions: what the journey's review (S2c) left pending when there is one
   * (the cuts it did not apply), else only the local pause cut (pauses at or over the
   * threshold, no AI). The editor never proposes AI cuts by itself (spec rule 2, section 8)
   * and never writes `journey.review`; only what still plays and was not dismissed.
   * The pauses are always the ones at or over the current threshold (D1: the Pauses field
   * re-marks them at once, also over a review; a pause the review already had keeps its cut).
   */
  private computeSugs(): void {
    this.rekeyReview();
    const review = this.ctx?.journey.review;
    let built: ReviewCut[] = [];
    try {
      // No transcripts given: only the pauses of the doc, never the analysis' cuts.
      built = reviewCuts(this.doc, new Map(), { level: "light", pauseMin: this.pauseCut() }).filter((c) => c.kind === "pausa");
    } catch {
      built = [];
    }
    let list: ReviewCut[];
    if (review) {
      const had = new Map(review.filter((c) => c.kind === "pausa").map((c) => [c.id, c]));
      // A pause the review did not have follows the review's pauses (on unless they were all off).
      const level = this.ctx?.journey.level;
      const on = this.pausesOn ?? (had.size ? [...had.values()].some((c) => c.enabled) : !!level && level !== "manual" && LEVEL_KINDS[level].includes("pausa"));
      const own = built.filter((c) => !had.has(c.id));
      for (const c of own) c.enabled = this.enabledBy.get(c.id) ?? on;
      this.ownReview = own;
      const pauses = built.map((c) => had.get(c.id) ?? c);
      const at = (c: ReviewCut) => this.index.get(c.keys[0]) ?? Number.MAX_SAFE_INTEGER;
      list = [...review.filter((c) => c.kind !== "pausa"), ...pauses].sort((a, b) => at(a) - at(b));
    } else {
      // Off until the person turns the Pauses switch on: the next button applies what is struck.
      for (const c of built) c.enabled = this.enabledBy.get(c.id) ?? this.pausesOn ?? false;
      this.ownReview = built;
      list = built;
    }
    const played = new Set(this.doc.tokens.filter((k) => !k.cut).map((k) => k.key));
    this.sugList = list.filter((c) => !this.dismissed.has(c.id) && c.keys.some((k) => played.has(k)));
    this.sugs.clear();
    for (const c of this.sugList) for (const k of c.keys) if (played.has(k) && !this.sugs.has(k)) this.sugs.set(k, { cut: c, kind: c.kind });
    if (this.sugCurrent >= this.sugList.length) this.sugCurrent = Math.max(0, this.sugList.length - 1);
  }

  /**
   * The journey's review on the project as it is now: a cut made here splits a clip, and the
   * proposals after it are then on new clips (their tokens have new keys). Built again from
   * the analysis, each proposal keeping the state the person left it in (by its id).
   */
  private reviewFor: unknown = null;
  /** The Edit with AI link the review was made for (11.5). */
  private aiFor: AiTextLink | null = null;
  private reviewSig = "";
  private rekeyReview(): void {
    const ctx = this.ctx;
    const p = this.store.project;
    const ai = ctx?.ai() ?? null;
    if (ctx && p && ai) {
      // Opened from Edit with AI: its cuts are the proposals, made again on the doc after every edit; on/off kept by id.
      // The doc too: the transcripts arrive after the editor opens (the project unchanged).
      const sig = `${this.scripts.size}:${this.doc.tokens.length}`;
      if (this.reviewFor === p && this.aiFor === ai && this.reviewSig === sig) return;
      this.reviewSig = sig;
      const was = this.aiFor === ai ? new Map((ctx.journey.review ?? []).map((c) => [c.id, c.enabled])) : new Map<string, boolean>();
      if (this.aiFor !== ai) this.dismissed.clear();
      this.aiFor = ai;
      this.reviewFor = p;
      try {
        ctx.journey.review = ai.proposals(this.doc, this.scripts).map((c) => (was.has(c.id) ? { ...c, enabled: was.get(c.id)! } : c));
      } catch {
        /* the review stays as it was */
      }
      return;
    }
    if (!ctx?.journey.review || !p || this.reviewFor === p) return;
    const level = cutsSession(ctx.journey).reviewLevel;
    if (!level) return;
    this.reviewFor = p;
    try {
      ctx.journey.review = buildReview(ctx, level, ctx.journey.review).cuts;
    } catch {
      /* the review stays as it was */
    }
  }

  private setEnabled(c: ReviewCut, on: boolean): void {
    c.enabled = on;
    if (this.ownReview?.includes(c)) this.enabledBy.set(c.id, on);
  }

  /** The cuts panel above the text (Cut tab, while there is text), and the footer that applies its struck cuts. */
  private paintSide(): void {
    const show = !!this.ctx && this.tab === "cut" && this.doc.tokens.length > 0;
    this.sugTop.hidden = !show;
    if (show) this.paintSugPanel(this.sugTop);
    if (this.ctx?.ai()) this.ctx.setAiLength(Math.max(0, this.length() - this.savings(this.sugList.filter((c) => c.enabled))));
    if (this.ctx && this.tab === "cut") this.paintFooter();
  }

  /** E1.5: the six switches with counts, `cut 3 of 12` with ◀ ▶, Remove N and Dismiss all. */
  private paintSugPanel(el: HTMLElement): void {
    const list = this.sugList;
    const rows = KINDS.map((kind) => {
      const cuts = list.filter((c) => c.kind === kind);
      const on = cuts.length > 0 && cuts.some((c) => c.enabled);
      const sw = h("input", { type: "checkbox", class: "te-switch", checked: on ? true : undefined, disabled: cuts.length ? undefined : true, "aria-label": kindLabel(kind) });
      sw.onchange = () => {
        if (kind === "pausa") this.pausesOn = sw.checked;
        for (const c of cuts) this.setEnabled(c, sw.checked);
        this.render();
      };
      const enabled = cuts.filter((c) => c.enabled);
      const count = !cuts.length ? "0" : on ? `${enabled.length} · −${fmtDuration(this.savings(enabled))}` : t("script.kindStays", { n: cuts.length });
      const row = h(
        "label",
        { class: `te-sug-kind k-${kind}${on ? " on" : ""}${cuts.length ? "" : " empty"}`, "data-act": "sug-kind", "data-kind": kind },
        sw,
        h("span", { class: "te-dot" }),
        h("span", { class: "te-sug-name" }, kindLabel(kind)),
        h("span", { class: "te-sug-count" }, count),
      );
      if (kind === "pausa") {
        // D1: every change is kept; the pauses are marked again at once.
        const keep = (v: number) => {
          setTextPrefs({ pauseCut: v });
          this.render();
        };
        row.querySelector(".te-sug-name")!.after(h("span", { class: "te-sug-pause" }, pauseCombo(this.pauseCut(), keep, { act: "sug-pause" })));
      }
      return row;
    });
    const n = list.length;
    const i = Math.min(this.sugCurrent, Math.max(0, n - 1));
    const prev = iconButton("left", t("script.prevCut"), () => this.gotoSug(-1), { cls: "sm", data: { act: "sug-prev" } });
    const next = iconButton("right", t("script.nextCut"), () => this.gotoSug(1), { cls: "sm", data: { act: "sug-next" } });
    const struck = list.filter((c) => c.enabled);
    const apply = h("button", { type: "button", class: "btn primary te-sug-apply", "data-act": "sug-apply", "data-tip": t("script.removeNTip"), disabled: struck.length ? undefined : true }, inlineIcon("trash", 14), h("span", {}, tn("script.removeN", struck.length)));
    apply.onclick = () => this.applySugs();
    const dismiss = h("button", { type: "button", class: "btn te-sug-dismiss", "data-act": "sug-dismiss-all" }, h("span", {}, t("script.dismissAll")));
    dismiss.onclick = () => this.dismissAll();
    prev.disabled = next.disabled = !n;
    dismiss.hidden = !n;
    const len = this.length();
    const after = h("span", { class: "te-sug-len", "data-tip": t("textCuts.lengthTip") }, fmtDuration(len), " → ", h("strong", {}, fmtDuration(Math.max(0, len - this.savings(struck)))));
    after.hidden = !struck.length;
    el.replaceChildren(
      h("div", { class: "te-sug-kinds" }, ...rows),
      h("div", { class: "te-sug-nav" }, after, h("span", { class: "spacer" }), h("span", { class: "te-sug-of" }, n ? t("script.cutOf", { i: i + 1, n }) : ""), prev, next, dismiss, apply),
    );
  }

  /** Seconds the cuts remove together (estimate, as the review shows it). */
  private savings(cuts: ReviewCut[]): number {
    const keys = new Set(cuts.flatMap((c) => c.keys));
    let s = 0;
    for (const k of this.doc.tokens) if (!k.cut && keys.has(k.key)) s += Math.max(0, k.end - k.start);
    return s;
  }

  /** ◀ ▶: the previous / next suggestion, into view, with the playhead there. */
  private gotoSug(d: number): void {
    const n = this.sugList.length;
    if (!n) return;
    this.sugCurrent = (this.sugCurrent + d + n) % n;
    const cut = this.sugList[this.sugCurrent];
    for (const el of this.body.querySelectorAll(".w.sug-cur")) el.classList.remove("sug-cur");
    const keys = cut.keys.filter((k) => this.token(k) && !this.token(k)!.cut);
    for (const k of keys) this.els.get(k)?.classList.add("sug-cur");
    const first = keys[0] ? this.els.get(keys[0]) : undefined;
    if (first) this.keepInView(first, true);
    const tok = keys[0] ? this.token(keys[0]) : undefined;
    if (tok) this.env.seek(tok.start);
    this.paintSide();
  }

  /** Remove N from the video: every struck suggestion, one undo. */
  private applySugs(): void {
    const cuts = this.sugList.filter((c) => c.enabled);
    if (!cuts.length) return;
    // An edit with "Hide the jumps" on keeps it in step with the new cuts; the journey's cuts follow its own choice (S2).
    const j = this.ctx?.journey;
    const ai = this.ctx?.ai();
    const zoom = (this.store.project?.clips.some((c) => c.autoZoom) ?? false) || (ai ? ai.jumpZoom : !!j?.review && j.jumpZoom);
    const before = this.store.project;
    this.edit((p, s) => applyReview(p, s, this.doc, cuts, { jumpZoom: zoom }, this.scripts));
    if (j && this.store.project !== before) {
      j.added.cuts += cuts.length;
      if (this.store.project?.clips.some((c) => c.autoZoom !== undefined)) j.added.jumpZoom = true;
    }
  }

  private dismissAll(): void {
    for (const c of this.sugList) this.dismissed.add(c.id);
    this.render();
  }

  /** The popover of a pending suggestion (the review's look): reason, Listen without it, Remove or Dismiss. */
  private sugPop(cut: ReviewCut, anchor?: HTMLElement): void {
    this.closePops();
    if (!anchor) return;
    const keys = cut.keys.filter((k) => this.token(k) && !this.token(k)!.cut);
    if (!keys.length) return;
    const toks = keys.map((k) => this.token(k)!);
    const a = Math.min(...toks.map((k) => k.start));
    const b = Math.max(...toks.map((k) => k.end));
    const listen = h("button", { type: "button", class: "btn sm", "data-act": "rev-listen" }, inlineIcon("play", 14), h("span", {}, t("script.listenWithout")));
    listen.onclick = () => this.ctx && playStretch(this.ctx.playback, Math.max(0, a - 2), b + 2, [a, b]);
    const remove = h("button", { type: "button", class: "btn sm primary", "data-act": "sug-cut" }, inlineIcon("trash", 14), h("span", {}, t("script.remove")));
    remove.onclick = () => {
      this.closePops();
      this.edit((p, s) => deleteTokens(p, s, this.doc, keys, this.scripts));
    };
    const dismiss = h("button", { type: "button", class: "btn sm", "data-act": "sug-dismiss" }, h("span", {}, t("script.dismiss")));
    dismiss.onclick = () => {
      this.closePops();
      this.dismissed.add(cut.id);
      this.render();
    };
    const pop = h(
      "div",
      { class: `rev-pop te-sugpop k-${cut.kind}`, role: "dialog" },
      h("div", { class: "te-pop-head" }, h("span", { class: "te-dot" }), h("strong", {}, kindLabel(cut.kind)), cut.note ? h("span", { class: "te-pop-note" }, ` · ${cut.note}`) : null),
      h("div", { class: "te-pop-acts" }, listen, remove, dismiss),
    );
    pop.addEventListener("mousedown", (e) => e.preventDefault());
    document.body.append(pop);
    const r = anchor.getBoundingClientRect();
    const w = pop.offsetWidth;
    const top = r.top - pop.offsetHeight - 8;
    Object.assign(pop.style, { left: `${Math.max(8, Math.min(r.left, window.innerWidth - w - 8))}px`, top: `${top < 8 ? r.bottom + 8 : top}px` });
    const off = (ev: MouseEvent) => {
      if (pop.contains(ev.target as Node) || anchor.contains(ev.target as Node)) return;
      this.closePops();
    };
    // Closed before the listener is on (Esc at once, a redraw): it must never be added then, or it
    // would stay and close every later popover at the press, before its buttons get the click.
    let open = true;
    setTimeout(() => open && document.addEventListener("mousedown", off, true));
    this.popOff = () => {
      open = false;
      document.removeEventListener("mousedown", off, true);
      pop.remove();
    };
  }

  // ------------------------------------------------------------ offers, chips, compact timeline

  /** E1.4: at most two outline chips, only when they apply. */
  private paintOffers(): void {
    const chips: HTMLElement[] = [];
    if (this.ctx && this.tab === "cut") {
      const n = foundHighlights(this.store.snapshot?.file ?? "");
      if (n) {
        const b = h("button", { type: "button", class: "btn te-offer", "data-act": "offer-highlights" }, inlineIcon("star", 14), h("span", {}, tn("textMore.title", n)));
        b.onclick = () => this.openMore("highlights");
        chips.push(b);
      }
      const id = this.doc.untranscribed[0];
      if (id) {
        const a = this.store.project?.assets.find((x) => x.id === id);
        const name = a?.name ?? a?.path.split(/[\\/]/).pop() ?? id;
        const b = h("button", { type: "button", class: "btn te-offer", "data-act": "offer-transcribe", "data-asset": id }, inlineIcon("caption", 14), h("span", {}, t("script.offerTranscribe", { name })));
        b.onclick = () => void this.transcribe([id]);
        chips.push(b);
      }
    }
    this.offers.replaceChildren(...chips.slice(0, 2));
    this.offers.hidden = !chips.length;
  }

  /** The assistant's chips for what is on screen (3.5). */
  private paintChips(): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const chip = (key: MessageKey, prompt?: string) => ({ title: t(key), prompt: prompt ?? t(key) });
    let fixed: { title: string; prompt: string }[] = [];
    let step: "text" | "captions" | undefined = "text";
    let selection = false;
    if (this.more?.current === "highlights") {
      fixed = [chip("textMore.chipTitles"), chip("textMore.chipOneMore"), chip("textMore.chipHook")];
      step = undefined;
    } else if (this.tab === "captions") {
      fixed = [chip("script.chipSpelling"), chip("script.chipBreak"), chip("script.chipNumbers")];
      step = "captions";
    } else if (this.selected.size) {
      const words = this.selTokens().filter((k) => k.kind !== "pause" && k.text.trim()).map((k) => k.text);
      const quote = words.length > 24 ? `${words.slice(0, 12).join(" ")} … ${words.slice(-8).join(" ")}` : words.join(" ");
      fixed = [chip("script.chipDirect", `${t("script.chipDirect")}: “${quote}”`), chip("script.chipFind"), chip("script.chipMove")];
      selection = true;
    }
    const key = JSON.stringify([fixed, step, selection]);
    if (key === this.chipKey) return;
    this.chipKey = key;
    ctx.setChips(fixed, step, selection ? { selection: true } : undefined);
  }

  /** The selected stretch on the compact timeline. */
  private syncTimelineSelection(played: ScriptToken[]): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const a = played.length ? Math.min(...played.map((k) => k.start)) : 0;
    const b = played.length ? Math.max(...played.map((k) => k.end)) : 0;
    const key = played.length ? `${a}-${b}` : "";
    if (key === this.tlSel) return;
    this.tlSel = key;
    if (played.length) ctx.timeline.setSelection(a, b);
    else ctx.timeline.clearSelection();
  }

  /**
   * Keys while the screen has the focus (not in a field): Delete / Backspace,
   * arrows (Shift: select), Ctrl+A / C / X / V / F / H, Enter (caption break),
   * F2 (correct), Esc. Returns true when handled.
   */
  handleKey(e: KeyboardEvent): boolean {
    if (!this.visible || !this.root.contains(document.activeElement)) return false;
    if ((document.activeElement as HTMLElement).closest("input, textarea")) return false;
    // A caption being typed in (the Captions tab's list): its keys are its own, never the hidden text's.
    if ((document.activeElement as HTMLElement).closest(".capl, [contenteditable]")) return false;
    // The Captions tab handles its own keys.
    if (this.tab === "captions" && !this.more?.isOpen) return false;
    const mod = e.ctrlKey || e.metaKey;
    let done = true;
    if (e.key === "Escape" && this.popOff) this.closePops();
    else if (e.key === "Escape" && this.more?.isOpen) this.more.close();
    else if (this.more?.isOpen) done = false;
    else if ((e.key === "Delete" || e.key === "Backspace") && !mod) {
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
      const key = this.caret ?? this.fixable() ?? [...this.selected][0];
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
function patchChildren(parent: HTMLElement, want: Node[]): boolean {
  const keep = new Set(want);
  let changed = false;
  for (const n of [...parent.childNodes]) if (!keep.has(n)) (n.remove(), (changed = true));
  let cur = parent.firstChild;
  for (const n of want) {
    if (n === cur) cur = cur.nextSibling;
    else (parent.insertBefore(n, cur), (changed = true));
  }
  return changed;
}
