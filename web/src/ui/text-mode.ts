/**
 * Text mode: the full-screen workspace next to the Timeline mode (docs/TEXT-JOURNEY.md,
 * sections 3 and 6.6). The shell owns the layout (content, preview and assistant
 * columns), the step bar, the footer, the assistant's chips and the compact
 * timeline; every screen is a module that registers itself here and draws only
 * inside the content column. Screens never touch web/src/main.ts.
 */
import type { JourneyState, StepSuggestion, TextScreenId } from "../../../src/core/text-journey.js";
import type { ScriptDoc, ScriptSources } from "../../../src/core/script.js";
import type { ServerEvent } from "../../../src/server/types.js";
import type { Project } from "../../../src/schema/project.js";
import type { EditorStore } from "../state/store.js";
import { TextTimeline, type TextTimelineRow } from "./text-timeline.js";
import { buildScript, reflowCaptions } from "../../../src/core/script.js";
import { captionItemLimits } from "../../../src/core/captions.js";
import { applyJumpZoom, newJourney, PAUSE_CUT_DEFAULT, stepSuggestions } from "../../../src/core/text-journey.js";
import type { SourceInfo } from "../../../src/core/timeline.js";
import { t, tn } from "../../../src/i18n/index.js";
import { api, withEnvelope, type TranscriptListItem } from "../api.js";
import { askAssistant, type AssistantDock } from "./chat.js";
import { h } from "./dom.js";
import { inlineIcon } from "./icons.js";

export type { TextScreenId } from "../../../src/core/text-journey.js";

/** A step of the journey (the step bar): 1 Sources, 2 Cuts, 3 Text, 4 Captions, 5 Review. */
export type JourneyStep = 1 | 2 | 3 | 4 | 5;

export interface FooterSpec {
  back?: { label: string; onClick(): void };
  secondary?: { label: string; icon?: string; onClick(): void };
  /** `finish`: the last step's button (green, a check): it ends the edit. */
  next: { step: string; what?: string; onClick(): void; busy?: boolean; disabled?: boolean; tip?: string; finish?: boolean };
}

/** The preview's playback, for screens that play from a word or listen to a passage. */
export interface TextPlayback {
  time(): number;
  seek(t: number): void;
  play(): void;
  pause(): void;
  toggle(): void;
  playing(): boolean;
  /** Called on every playhead move while the screen is mounted; returns the unsubscribe. */
  onTime(fn: (t: number) => void): () => void;
}

/** A second tab of the assistant column (E1.5 "Suggestions · N"), drawn by the screen. */
export interface SidePanel {
  label: string;
  count?: number;
  /** Draws the tab's content in `host`; returns its cleanup. */
  mount(host: HTMLElement): () => void;
}

export interface TextCtx {
  store: EditorStore;
  journey: JourneyState; // 6.3, mutable
  scripts(): ScriptSources; // cached bundles, kept fresh by the "transcript" events
  doc(): ScriptDoc; // buildScript of the current project
  go(screen: TextScreenId, params?: Record<string, unknown>): void;
  finish(): void; // leave Text mode (E4)
  message(text: string, kind?: "error" | "warn" | "info"): void;
  setStep(step: JourneyStep | null, note?: string): void; // step bar; null hides it
  setFooter(f: FooterSpec | null): void;
  setChips(fixed: { title: string; prompt: string }[], step?: StepSuggestion["step"], opts?: ChipOpts): void; // AI ones are added by the shell
  timeline: { setRows(rows: TextTimelineRow[]): void; setScan(fraction: number | null): void; setSelection(a: number, b: number): void; clearSelection(): void };
  onEvent(fn: (e: ServerEvent) => void): () => void; // server events while mounted
  // ---- beyond the 6.6 contract (needed by the screens; see docs/text-journey/handoff/P1.md)
  /** The preview's playback (the column at the side). */
  playback: TextPlayback;
  /** The editor's toolbars, in the row under the top bar where the journey's step bar goes; null clears it. */
  setToolbar(el: HTMLElement | null): void;
  /** The assistant column's second tab (E1, E2); null removes it. Set again with the same object, it only repaints its label (the count) and stays as it is. */
  setSidePanel(p: SidePanel | null): void;
  /**
   * The preview column draws `map(store.project)` while a map is set (9.3 X10: S3 shows the
   * captions Next would create). Saves, undo and `store.project` never see it; it is drawn
   * again on every change of the project. A drag or a corner of a caption that exists only
   * there changes `subtitles.style` of the real project (one undo step). `null` gives the
   * preview back; the shell also clears it when the screen goes.
   */
  previewProject(map: PreviewMap | null): void;
}
/** What the preview column draws instead of the project (TextCtx.previewProject). */
export type PreviewMap = (p: Project) => Project;
/** setChips' third argument (beyond 6.6): `selection` heads the chips "Suggestions for the selection" (E1 with words selected). */
export interface ChipOpts {
  selection?: boolean;
}
export interface TextScreenModule {
  id: TextScreenId;
  mount(host: HTMLElement, ctx: TextCtx, params?: Record<string, unknown>): () => void; // returns unmount
}

const screens = new Map<TextScreenId, TextScreenModule>();

export function registerTextScreen(m: TextScreenModule): void {
  screens.set(m.id, m);
}

/** The registered module of a screen; one that is not registered falls back to the editor. */
export function textScreen(id: TextScreenId): TextScreenModule | undefined {
  return screens.get(id) ?? screens.get("editor");
}

// ------------------------------------------------------------ the shell


/** Browser-only preferences of Text mode (6.3), one localStorage key. */
export interface TextPrefs {
  /** The assistant column is open (default true). */
  assistantOpen?: boolean;
  /** How the editor shows the text. */
  view?: "clean" | "spoken";
  /** "Hide the cuts" (S2 and the editor), default on. */
  jumpZoom?: boolean;
  /** Shortest pause the pause cut removes (s), default PAUSE_CUT_DEFAULT. */
  pauseCut?: number;
  /** Summary target length (s). */
  summaryTarget?: number;
}
const PREFS_KEY = "chrisCut.textPrefs";
/** The editor's pause threshold before the prefs existed (still read by text-screen.ts). */
const OLD_PAUSE_KEY = "chrisCut.textPause";
/** The docked chat's own collapsed state (web/src/ui/chat.ts); in Text mode the column collapses instead. */
const OLD_COLLAPSED_KEY = "chrisCut.textAssistantCollapsed";

export function textPrefs(): TextPrefs {
  let p: TextPrefs = {};
  try {
    p = JSON.parse(localStorage.getItem(PREFS_KEY) ?? "{}") ?? {};
  } catch {
    /* a broken value starts over */
  }
  // Read once from the older keys.
  let migrated = false;
  if (p.pauseCut === undefined && Number(localStorage.getItem(OLD_PAUSE_KEY)) > 0) {
    p.pauseCut = Number(localStorage.getItem(OLD_PAUSE_KEY));
    migrated = true;
  }
  if (p.assistantOpen === undefined && localStorage.getItem(OLD_COLLAPSED_KEY) === "1") {
    p.assistantOpen = false;
    migrated = true;
  }
  if (migrated) localStorage.setItem(PREFS_KEY, JSON.stringify(p));
  return p;
}
/**
 * "Hide the cuts" is on for this project: its cuts already have the alternating zoom, or
 * it has no cut to zoom yet and the person did not turn it off (it is on by default). A
 * project whose cuts have no zoom had it turned off: the next cuts made by text follow that.
 */
/** Two looks fit the same words in a caption made from the text. */
function sameItemLimits(a: Project, b: Project): boolean {
  const x = captionItemLimits(a);
  const y = captionItemLimits(b);
  return x.words === y.words && x.chars === y.chars;
}

export function cutsHidden(p: Project, sources: Map<string, SourceInfo>): boolean {
  if (p.clips.some((c) => c.autoZoom)) return true;
  return (textPrefs().jumpZoom ?? true) && applyJumpZoom(p, sources) === p;
}

export function setTextPrefs(patch: Partial<TextPrefs>): void {
  localStorage.setItem(PREFS_KEY, JSON.stringify({ ...textPrefs(), ...patch }));
}

/** What main.ts gives the shell. */
export interface TextModeEnv {
  store: EditorStore;
  /** The editor of the text (E1): hosted, unchanged, by the "editor" screen. */
  editor: {
    show(on: boolean): void;
    goTo(o: { clipId?: string; time?: number }): void;
  };
  /** The editor's assistant panel, docked in the assistant column while Text mode is open. */
  assistant: AssistantDock;
  playback: Omit<TextPlayback, "onTime">;
  message(text: string, kind?: "error" | "warn" | "info"): void;
  /** Fits the preview to its place (after moving it). */
  fit(): void;
  /** The full timeline (all tracks), shown in place of the compact rows on request. */
  timeline: { render(): void };
  /** Text mode opened or closed (main.ts saves the panel in the view). */
  changed?(open: boolean): void;
  /** The preview (engine and handles) draws `map(store.project)` while set (TextCtx.previewProject). */
  previewProject?(map: PreviewMap | null): void;
}

/** Where a moved node lives in the Timeline layout: parent and the node after it. */
interface Home {
  node: HTMLElement;
  parent: Node;
  next: Node | null;
}

/**
 * The journey's steps, each a screen (3 and 5 are the editor's two tabs): Sources, Cuts (how much
 * the AI cuts, its review), Text (cut by the text), Captions (their look) and Review (the captions'
 * lines, the last check before the edit goes to the timeline).
 */
const JOURNEY_STEPS: Record<JourneyStep, { screen: TextScreenId; params?: Record<string, unknown> }> = {
  1: { screen: "sources" },
  2: { screen: "cuts" },
  3: { screen: "editor" },
  4: { screen: "captions" },
  5: { screen: "editor", params: { tab: "captions" } },
};
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

/**
 * The cached transcript bundles of the project's files, kept fresh by the
 * "transcript" events (the same requests the editor makes).
 */
class ScriptCache {
  readonly scripts: ScriptSources = new Map();
  private list = new Map<string, string>();
  private have = new Map<string, string>();
  /** How many times each bundle changed on the server (a fetch already on its way may hold the older one). */
  private gen = new Map<string, number>();
  private loading: Promise<void> | null = null;
  private dirty = true;
  constructor(private readonly changed: () => void) {}

  setList(list: TranscriptListItem[]): void {
    this.list = new Map(list.map((x) => [x.assetId, x.createdAt ?? ""]));
    for (const id of [...this.scripts.keys()]) if (!this.list.has(id)) (this.scripts.delete(id), this.have.delete(id));
    this.dirty = true;
  }
  onTranscript(assetId: string): void {
    this.gen.set(assetId, (this.gen.get(assetId) ?? 0) + 1);
    this.have.delete(assetId);
    if (!this.list.has(assetId)) this.list.set(assetId, "");
    this.dirty = true;
  }
  get ready(): boolean {
    return !this.dirty && !this.loading;
  }
  /** Fetches the bundles that are new or changed. */
  load(): Promise<void> {
    if (this.loading) return this.loading;
    if (!this.dirty) return Promise.resolve();
    this.dirty = false;
    const want = [...this.list].filter(([id, at]) => this.have.get(id) !== at);
    this.loading = Promise.all(
      want.map(async ([id, at]) => {
        const gen = this.gen.get(id) ?? 0;
        try {
          const b = await api.transcript(id);
          if (b) {
            this.scripts.set(id, { transcript: b.transcript, analysis: b.analysis, envelope: this.scripts.get(id)?.envelope });
            if (!this.scripts.get(id)!.envelope) void withEnvelope(this.scripts, id);
            // Changed again while this one was on its way (the AI pass stored its analysis right after the
            // transcript): this answer may be the older bundle, so it is fetched again.
            if ((this.gen.get(id) ?? 0) === gen) this.have.set(id, at);
          }
        } catch {
          /* shown as untranscribed */
        }
      }),
    ).then(() => {
      this.loading = null;
      if (want.length) this.changed();
      if (this.dirty) return this.load();
    });
    return this.loading;
  }
}

export class TextMode {
  private open_ = false;
  private homes: Home[] = [];
  private readonly root = $("textMode");
  private readonly bar = h("div", { class: "tm-bar", hidden: true });
  private readonly cols = h("div", { class: "tm-cols" });
  private readonly content = h("div", { class: "tm-content" });
  private readonly preview = h("aside", { class: "tm-preview", "aria-label": t("textShell.preview") });
  private readonly stageHost = h("div", { class: "tm-stage" });
  private readonly playRow = h("div", { class: "tm-play" });
  private readonly time = h("span", { class: "tm-time" }, "00:00");
  private readonly assist = h("aside", { class: "tm-assist", "aria-label": t("textShell.assistant") });
  private readonly assistTabs = h("div", { class: "tm-assist-tabs", role: "tablist", hidden: true });
  private readonly assistPane = h("div", { class: "tm-assist-pane" });
  private readonly sidePane = h("div", { class: "tm-side-pane", hidden: true });
  private readonly chipsLine = h("div", { class: "tm-chips-line", hidden: true });
  private readonly chips = h("div", { class: "tm-chips" });
  private readonly chatHost = h("div", { class: "tm-chat" });
  private readonly foot = h("div", { class: "tm-foot", role: "group", "aria-label": t("textShell.nav"), hidden: true });
  private readonly tlRow = h("div", { class: "tm-tl" });
  private readonly tlFull = h("div", { class: "tm-tl-full", hidden: true });
  private readonly tlHost = h("div", { class: "tm-tl-compact" });
  private tt: TextTimeline | null = null;
  private fullOn = false;
  private timelineHome: Home | null = null;

  private journeys = new Map<string, JourneyState>();
  private cache: ScriptCache;
  private docCache: { project: unknown; media: unknown; scripts: number; doc: ScriptDoc } | null = null;
  private scriptsVersion = 0;

  /** The screen on show and how to take it down. */
  private current: { id: TextScreenId; unmount: () => void; ctx: TextCtx; drop: (() => void)[] } | null = null;
  private entering = 0;
  private chipState: { fixed: { title: string; prompt: string }[]; step?: StepSuggestion["step"]; selection?: boolean } = { fixed: [] };
  private stepState: { step: JourneyStep | null; note?: string } = { step: null };
  private toolbarEl: HTMLElement | null = null;
  private side: { panel: SidePanel; drop: (() => void) | null } | null = null;
  private sideOn = false;
  private eventFns = new Set<(e: ServerEvent) => void>();
  private timeFns = new Set<(t: number) => void>();
  private assistantOpen: boolean;
  private toastTimer = 0;
  /** A screen set a preview map (cleared when it goes). */
  private previewing = false;

  constructor(private readonly env: TextModeEnv) {
    this.cache = new ScriptCache(() => {
      this.scriptsVersion++;
      this.renderChips();
      // Text came (or went): the steps that need it open (or close).
      this.paintBar();
      this.ttCall((tt) => tt.render());
    });
    this.assistantOpen = textPrefs().assistantOpen ?? true;
    // A look that fits more or fewer words in a caption splits the captions again, from the text.
    env.store.reflow = (prev, next) => this.reflow(prev, next);

    // The preview column: title, the moved stage, play + time.
    this.preview.append(h("div", { class: "tm-col-title" }, t("textShell.preview")), this.stageHost, this.playRow);
    // The assistant column: tabs (editor only), header, chips line, chips, the docked chat.
    const collapse = h("button", { type: "button", class: "btn sm tm-collapse", "data-act": "assistant-collapse", "data-tip": t("textShell.collapseTip"), "aria-label": t("textShell.collapseTip") }, inlineIcon("chevronRight", 14), h("span", {}, t("textShell.collapse")));
    collapse.onclick = () => this.setAssistantOpen(false);
    this.assistPane.append(
      h("div", { class: "tm-assist-head" }, inlineIcon("spark", 15), h("span", { class: "tm-assist-title" }, t("textShell.assistant")), collapse),
      this.chipsLine,
      this.chips,
      this.chatHost,
    );
    this.assist.append(this.assistTabs, this.assistPane, this.sidePane);
    this.cols.append(this.content, this.preview, this.assist);
    // The compact timeline's controls row stays above the full timeline when "all tracks" shows.
    this.tlRow.append(this.tlHost, this.tlFull);
    this.root.append(this.bar, this.cols, this.foot, this.tlRow);

    // The top bar: the mode switch and the green Finish button.
    for (const b of document.querySelectorAll<HTMLButtonElement>('[data-act="mode-timeline"]')) b.onclick = () => this.close();
    for (const b of document.querySelectorAll<HTMLButtonElement>('[data-act="text-finish"]')) b.onclick = () => this.finishStep();
    document.querySelector<HTMLButtonElement>('[data-act="mode-text"]')!.onclick = () => this.open();

    // The compact timeline (empty until it is built: the stub throws).
    try {
      this.tt = new TextTimeline(this.tlHost, env.store, {
        time: () => env.playback.time(),
        seek: (t) => env.playback.seek(t),
        toggle: () => env.playback.toggle(),
        playing: () => env.playback.playing(),
        fullTimeline: { show: (on) => this.showFullTimeline(on) },
        doc: () => this.doc(),
        scripts: () => this.cache.scripts,
        journey: () => this.journey,
      });
    } catch {
      this.tt = null;
    }
    this.tlRow.classList.toggle("empty", !this.tt);

    env.store.on((reason) => {
      if (reason === "project" || reason === "media") this.ttCall((tt) => tt.render());
    });

    registerTextScreen(this.editorScreen());
    this.paintModeSwitch();
  }

  get isOpen(): boolean {
    return this.open_;
  }

  /** For tests and automation (window.chrisCut.textMode): the same as registerTextScreen. */
  register(m: TextScreenModule): void {
    registerTextScreen(m);
  }

  /** The screen on show (null when Text mode is closed). */
  get screen(): TextScreenId | null {
    return this.open_ ? (this.current?.id ?? null) : null;
  }

  /** The journey of the open project (in memory, lost on reload). */
  get journey(): JourneyState {
    const key = this.env.store.snapshot?.file ?? "";
    let j = this.journeys.get(key);
    if (!j) {
      const p = textPrefs();
      j = newJourney({ pauseMin: p.pauseCut ?? PAUSE_CUT_DEFAULT, jumpZoom: p.jumpZoom ?? true, targetSeconds: p.summaryTarget });
      this.journeys.set(key, j);
    }
    return j;
  }

  /** The full timeline (all tracks) is shown in place of the compact rows. */
  get fullTimeline(): boolean {
    return this.fullOn;
  }

  // ------------------------------------------------------------ open / close

  /**
   * Enters Text mode (or, already in it, goes to `o.screen`). Without a screen: where
   * a journey was left in this session, else the editor when some file on the timeline
   * is transcribed, else Start.
   */
  open(o: { screen?: TextScreenId; params?: Record<string, unknown> } = {}): void {
    if (!this.open_) this.enter();
    const seq = ++this.entering;
    const pick = () => {
      if (seq !== this.entering || !this.open_) return;
      const j = this.journey;
      const screen = o.screen ?? j.screen ?? (this.doc().tokens.length ? "editor" : "sources");
      this.go(screen, o.params ?? (o.screen ? undefined : j.params));
    };
    if (o.screen || this.cache.ready) pick();
    else void this.cache.load().then(pick);
  }

  private enter(): void {
    this.open_ = true;
    this.journey.added = { cuts: 0, captions: 0, jumpZoom: false };
    // The last visit's toast belongs to the Timeline: it does not come along.
    document.querySelector(".tm-toast")?.remove();
    clearTimeout(this.toastTimer);
    this.move($("stage"), this.stageHost);
    // The empty #captionBar placeholder of index.html moves with the stage (3.3) and stays hidden:
    // no caption bar over the preview (3.4); the captions' look is edited in the S3 panel (S3, E2).
    this.move($("captionBar"), this.stageHost, $("stage"));
    this.move(document.querySelector<HTMLElement>(".center > .transport")!, this.playRow);
    this.playRow.append(this.time);
    this.root.hidden = false;
    document.body.classList.add("texto");
    this.applyAssistant();
    // In Text mode the column collapses, not the docked chat.
    localStorage.setItem(OLD_COLLAPSED_KEY, "0");
    this.env.assistant.enter(this.chatHost);
    this.onTime(this.env.playback.time());
    this.paintModeSwitch();
    void this.cache.load();
    this.env.changed?.(true);
    this.env.fit();
  }

  /**
   * The green "Finish and go to the timeline": from the editor, with captions whose look
   * was not shown in this session (Automatic, or captions made in the editor), the
   * caption look (S3) comes first, as the last step; its button finishes. Else it leaves.
   */
  finishStep(): void {
    const p = this.env.store.project;
    const j = this.journey;
    if (this.open_ && this.current?.id === "editor" && p?.subtitles.items.length && !p.subtitles.hidden && !j.styleSeen) {
      this.go("captions", { alone: true, finish: true });
      return;
    }
    this.close();
  }

  /** Leaves Text mode (E4): everything done stays; the Timeline layout comes back as it was. */
  close(): void {
    if (!this.open_) return;
    this.entering++;
    this.unmount();
    this.showFullTimeline(false);
    this.env.assistant.leave();
    this.time.remove();
    for (const m of this.homes.reverse()) m.parent.insertBefore(m.node, m.next);
    this.homes = [];
    this.root.hidden = true;
    document.body.classList.remove("texto");
    this.open_ = false;
    this.paintModeSwitch();
    this.applyAssistant();
    this.env.changed?.(false);
    this.env.fit();
    this.toast();
  }

  toggle(): void {
    if (this.open_) this.close();
    else this.open();
  }

  private move(node: HTMLElement, into: HTMLElement, before: Node | null = null): void {
    this.homes.push({ node, parent: node.parentNode!, next: node.nextSibling });
    into.insertBefore(node, before);
  }

  private paintModeSwitch(): void {
    for (const b of document.querySelectorAll<HTMLButtonElement>("[data-act=mode-timeline], [data-act=mode-text]")) {
      const on = (b.dataset.act === "mode-text") === this.open_;
      b.classList.toggle("on", on);
      b.setAttribute("aria-pressed", String(on));
    }
  }

  /** E4: what the journey added in this visit, for 6 s over the preview. */
  private toast(): void {
    const a = this.journey.added;
    const parts = [a.cuts ? tn("textShell.cutsApplied", a.cuts) : "", a.captions ? tn("textShell.captionsCreated", a.captions) : "", a.jumpZoom ? t("textShell.zoomOn") : ""].filter(Boolean);
    document.querySelector(".tm-toast")?.remove();
    clearTimeout(this.toastTimer);
    if (!parts.length) return;
    const el = h("div", { class: "tm-toast", role: "status" }, inlineIcon("check", 15), h("span", {}, parts.join(" · ")));
    $("stage").append(el);
    this.toastTimer = window.setTimeout(() => el.remove(), 6000);
  }

  // ------------------------------------------------------------ screens

  /** Shows a screen in the content column (one that is not registered falls back to the editor). */
  go(screen: TextScreenId, params?: Record<string, unknown>): void {
    if (!this.open_) return this.open({ screen, params });
    const m = textScreen(screen);
    if (!m) return;
    this.unmount();
    const j = this.journey;
    // A journey left half way reopens there; the editor ends it (and so does Finish's last step).
    if (m.id === "editor" || params?.finish) {
      j.screen = null;
      j.params = undefined;
    } else {
      j.screen = m.id;
      j.params = params;
    }
    const host = h("div", { class: `tm-screen tm-screen-${m.id}` });
    this.content.replaceChildren(host);
    this.content.scrollTop = 0;
    const drop: (() => void)[] = [];
    const ctx = this.makeCtx(drop);
    this.current = { id: m.id, unmount: () => {}, ctx, drop };
    try {
      this.current.unmount = m.mount(host, ctx, params);
    } catch (e) {
      console.error(e);
      this.env.message((e as Error).message, "error");
    }
  }

  private unmount(): void {
    const c = this.current;
    if (!c) return;
    this.current = null;
    try {
      c.unmount();
    } catch (e) {
      console.error(e);
    }
    for (const d of c.drop) d();
    this.setStep(null);
    this.setFooter(null);
    this.setToolbar(null);
    this.setSidePanel(null);
    this.setPreview(null);
    this.chipState = { fixed: [] };
    this.renderChips();
    this.ttCall((tt) => (tt.setScan(null), tt.clearSelection()));
    this.content.replaceChildren();
  }

  private makeCtx(drop: (() => void)[]): TextCtx {
    const self = this;
    const env = this.env;
    const live = () => this.current?.drop === drop;
    return {
      store: env.store,
      get journey() {
        return self.journey;
      },
      scripts: () => this.cache.scripts,
      doc: () => this.doc(),
      go: (screen, params) => this.go(screen, params),
      finish: () => this.close(),
      message: (text, kind) => env.message(text, kind),
      setStep: (step, note) => live() && this.setStep(step, note),
      setFooter: (f) => live() && this.setFooter(f),
      setChips: (fixed, step, opts) => {
        if (!live()) return;
        this.chipState = { fixed, step, selection: opts?.selection };
        this.renderChips();
      },
      timeline: {
        setRows: (rows) => live() && this.ttCall((tt) => tt.setRows(rows)),
        setScan: (f) => live() && this.ttCall((tt) => tt.setScan(f)),
        setSelection: (a, b) => live() && this.ttCall((tt) => tt.setSelection(a, b)),
        clearSelection: () => live() && this.ttCall((tt) => tt.clearSelection()),
      },
      onEvent: (fn) => {
        this.eventFns.add(fn);
        const off = () => this.eventFns.delete(fn);
        drop.push(off);
        return off;
      },
      playback: {
        ...env.playback,
        onTime: (fn) => {
          this.timeFns.add(fn);
          const off = () => this.timeFns.delete(fn);
          drop.push(off);
          return off;
        },
      },
      setToolbar: (el) => live() && this.setToolbar(el),
      setSidePanel: (p) => live() && this.setSidePanel(p),
      // Only the live screen changes the preview: a stale screen's null (an async run that ends
      // after it unmounted) must not clear the next screen's map; unmount already cleared its own.
      previewProject: (map) => live() && this.setPreview(map),
    };
  }

  /** The preview column draws `map(store.project)` (TextCtx.previewProject); null gives it back. */
  private setPreview(map: PreviewMap | null): void {
    if (!map && !this.previewing) return;
    this.previewing = !!map;
    this.env.previewProject?.(map);
  }

  /** The editor (E1): the existing TextScreen, moved into the content column while it shows. */
  private editorScreen(): TextScreenModule {
    return {
      id: "editor",
      mount: (host, ctx, params) => {
        const pane = $("script");
        const home: Home = { node: pane, parent: pane.parentNode!, next: pane.nextSibling };
        host.append(pane);
        pane.hidden = false;
        this.env.editor.show(true);
        const at = params?.at as { clipId?: string; time?: number } | undefined;
        if (at) this.env.editor.goTo(at);
        ctx.setChips([], "text");
        ctx.timeline.setRows(["suggestions", "words", "speech", "captions"]);
        return () => {
          this.env.editor.show(false);
          pane.hidden = true;
          home.parent.insertBefore(pane, home.next);
        };
      },
    };
  }

  // ------------------------------------------------------------ data

  /** buildScript of the project now (cached until the project, the media or a transcript changes). */
  doc(): ScriptDoc {
    const store = this.env.store;
    const p = store.project;
    if (!p) return { blocks: [], tokens: [], untranscribed: [] };
    const c = this.docCache;
    if (c && c.project === p && c.media === store.media && c.scripts === this.scriptsVersion) return c.doc;
    const sources = new Map(Object.entries(store.media ?? {})) as Map<string, SourceInfo>;
    const doc = buildScript(p, sources, this.cache.scripts);
    this.docCache = { project: p, media: store.media, scripts: this.scriptsVersion, doc };
    return doc;
  }

  /**
   * The captions split again for a new look (`reflowCaptions`). Without the script yet
   * (Text mode not opened since the app started), it is loaded and the captions are split
   * as part of the same edit (`store.amend`), unless something changed them meanwhile.
   */
  private reflow(prev: Project, next: Project): Project {
    if (!next.subtitles.items.length || sameItemLimits(prev, next)) return next;
    const store = this.env.store;
    const sources = (): Map<string, SourceInfo> => new Map(Object.entries(store.media ?? {})) as Map<string, SourceInfo>;
    if (this.cache.ready) return reflowCaptions(prev, next, sources(), this.cache.scripts);
    const base = prev;
    void this.cache.load().then(() => {
      const now = store.project;
      if (!now || !sameItemLimits(now, next)) return;
      const out = reflowCaptions(base, now, sources(), this.cache.scripts);
      if (out !== now) store.amend(out);
    });
    return next;
  }

  /** GET /api/transcripts (main.ts loads it at boot and after every transcript). */
  setTranscripts(list: TranscriptListItem[]): void {
    this.cache.setList(list);
    if (this.open_) void this.cache.load();
  }

  /** A server event: transcripts are fetched again; the screen on show gets it too. */
  onEvent(e: ServerEvent): void {
    if (e.type === "transcript" && !e.partial) {
      this.cache.onTranscript(e.assetId);
      if (this.open_) void this.cache.load();
    }
    // A file's envelope was made (of the voice alone, it takes a while): the cuts from now on use it.
    if (e.type === "job" && e.job.type === "envelope" && e.job.status === "done" && e.job.assetId && this.cache.scripts.has(e.job.assetId)) void withEnvelope(this.cache.scripts, e.job.assetId);
    if (!this.open_) return;
    for (const fn of [...this.eventFns]) {
      try {
        fn(e);
      } catch (err) {
        console.error(err);
      }
    }
  }

  /** The playhead moved. */
  onTime(tt: number): void {
    if (!this.open_) return;
    this.time.textContent = mmss(tt);
    this.ttCall((x) => x.setTime(tt));
    for (const fn of [...this.timeFns]) fn(tt);
  }

  private ttCall(fn: (tt: TextTimeline) => void): void {
    if (!this.tt) return;
    try {
      fn(this.tt);
    } catch {
      /* the compact timeline is not built yet */
    }
  }

  // ------------------------------------------------------------ the full timeline

  /** "All tracks": the full timeline (its very node) in place of the compact rows, and back. */
  private showFullTimeline(on: boolean): void {
    if (on === this.fullOn || (on && !this.open_)) return;
    this.fullOn = on;
    const tl = $("timeline");
    if (on) {
      this.timelineHome = { node: tl, parent: tl.parentNode!, next: tl.nextSibling };
      this.tlFull.append(tl);
    } else if (this.timelineHome) {
      this.timelineHome.parent.insertBefore(tl, this.timelineHome.next);
      this.timelineHome = null;
    }
    this.tlFull.hidden = !on;
    this.ttCall((tt) => tt.showRows(!on));
    document.body.classList.toggle("tm-full-tl", on);
    this.env.timeline.render();
    this.env.fit();
  }

  // ------------------------------------------------------------ assistant column

  /** The top bar's Assistant button in Text mode: shows or collapses the column (remembered). */
  toggleAssistant(): void {
    this.setAssistantOpen(!this.assistantOpen);
  }

  setAssistantOpen(on: boolean): void {
    this.assistantOpen = on;
    setTextPrefs({ assistantOpen: on });
    this.applyAssistant();
    this.env.fit();
  }

  get assistantIsOpen(): boolean {
    return this.assistantOpen;
  }

  /** The column's state on the top-bar button: pressed while open, in Text mode only (in Timeline mode it is the plain chat toggle, as before). */
  private applyAssistant(): void {
    document.body.classList.toggle("tm-assist-off", !this.assistantOpen);
    const b = document.querySelector<HTMLElement>("[data-act=assistant-toggle]");
    if (this.open_) b?.setAttribute("aria-pressed", String(this.assistantOpen));
    else b?.removeAttribute("aria-pressed");
  }

  private renderChips(): void {
    const { fixed, step, selection } = this.chipState;
    let ai: StepSuggestion[] = [];
    if (step) {
      try {
        ai = stepSuggestions(this.cache.scripts, step, 3);
      } catch {
        ai = []; // no AI chips until the journey logic is built
      }
    }
    const list = [...ai.map((s) => ({ title: s.title, prompt: s.prompt })), ...fixed].slice(0, 3);
    this.chips.replaceChildren(
      ...list.map((c) => {
        const b = h("button", { type: "button", class: "tm-chip", "data-act": "assistant-chip" }, inlineIcon("spark", 13), h("span", {}, c.title));
        b.onclick = () => askAssistant(c.prompt);
        return b;
      }),
    );
    const id = this.current?.id;
    this.chipsLine.textContent = selection
      ? t("textShell.chipsSelection")
      : ai.length
        ? t("textShell.chipsAi")
        : id && id !== "editor"
          ? t("textShell.chipsStep")
          : step === "captions"
            ? t("textShell.chipsCaptions")
            : t("textShell.chips");
    this.chipsLine.hidden = !list.length;
  }

  /** E1, E2: a second tab next to the assistant ("Suggestions · N"). */
  private setSidePanel(p: SidePanel | null): void {
    // The same panel again: only its label (the count) is painted, the tab stays as it is.
    if (p && this.side?.panel === p) return this.paintSide();
    this.side?.drop?.();
    this.side = p ? { panel: p, drop: null } : null;
    this.sideOn = false;
    this.paintSide();
  }

  private paintSide(): void {
    const s = this.side;
    this.assistTabs.hidden = !s;
    this.assistTabs.replaceChildren();
    if (s) {
      const tab = (label: string, on: boolean, act: string, click: () => void) => {
        const b = h("button", { type: "button", role: "tab", class: `tm-tab${on ? " on" : ""}`, "aria-selected": String(on), "data-act": act }, label);
        b.onclick = click;
        return b;
      };
      this.assistTabs.append(
        tab(t("textShell.assistant"), !this.sideOn, "assistant-tab", () => this.showSide(false)),
        tab(s.panel.count !== undefined ? `${s.panel.label} · ${s.panel.count}` : s.panel.label, this.sideOn, "side-tab", () => this.showSide(true)),
      );
    }
    this.assistPane.hidden = this.sideOn;
    this.sidePane.hidden = !this.sideOn;
  }

  private showSide(on: boolean): void {
    const s = this.side;
    if (!s || on === this.sideOn) return;
    this.sideOn = on;
    if (on) s.drop = s.panel.mount(this.sidePane);
    else {
      s.drop?.();
      s.drop = null;
      this.sidePane.replaceChildren();
    }
    this.paintSide();
  }

  // ------------------------------------------------------------ step bar, toolbar, footer

  private setStep(step: JourneyStep | null, note?: string): void {
    this.stepState = { step, note };
    this.paintBar();
  }

  private setToolbar(el: HTMLElement | null): void {
    this.toolbarEl = el;
    this.paintBar();
  }

  /** The step bar (every step a button: back or forward, once there is text to work on) and, under it, the editor's toolbars. */
  private paintBar(): void {
    const { step, note } = this.stepState;
    this.bar.replaceChildren();
    this.bar.hidden = step === null && !this.toolbarEl;
    this.bar.className = `tm-bar${this.toolbarEl ? " tools" : ""}`;
    if (step !== null) {
      const nav = h("nav", { class: "tm-steps", "aria-label": t("textShell.steps") });
      // Without any transcribed text, only Sources has something to show.
      const text = this.doc().tokens.length > 0;
      for (const n of [1, 2, 3, 4, 5] as const) {
        if (n > 1) nav.append(h("span", { class: "tm-step-line", "aria-hidden": "true" }));
        const state = n < step ? "done" : n === step ? "current" : "todo";
        const name = t(`textShell.step${n}`);
        const mark = h("span", { class: "tm-step-mark" }, state === "done" ? inlineIcon("check", 13) : String(n));
        const open = n === 1 || text;
        const el = h(
          "button",
          {
            type: "button",
            class: `tm-step ${state}`,
            "data-act": "journey-step",
            "data-step": String(n),
            "aria-current": state === "current" ? "step" : undefined,
            disabled: state === "current" || !open ? true : undefined,
            "data-tip": !open ? t("textShell.stepNeedsText") : undefined,
          },
          mark,
          h("span", { class: "tm-step-name" }, name),
          state === "current" && note ? h("span", { class: "tm-step-note" }, note) : null,
        );
        if (state !== "current" && open) el.onclick = () => this.go(JOURNEY_STEPS[n].screen, JOURNEY_STEPS[n].params);
        nav.append(el);
      }
      this.bar.append(h("div", { class: "tm-bar-steps" }, nav));
    }
    if (this.toolbarEl) this.bar.append(this.toolbarEl);
  }

  /**
   * The footer. Its buttons are kept and changed in place: a screen paints its footer again
   * on any change (a field that commits on blur repaints while the pointer is down on Next),
   * and a button built anew under the pointer would lose that click.
   */
  private setFooter(f: FooterSpec | null): void {
    this.foot.hidden = !f;
    if (!f) return void this.foot.replaceChildren();
    const fb = this.footButtons;
    const label = (el: HTMLElement, icon: string | undefined, text: string) => {
      const key = `${icon ?? ""}|${text}`;
      if (el.dataset.paint === key) return;
      el.dataset.paint = key;
      el.replaceChildren(...(icon ? [inlineIcon(icon, 16)] : []), h("span", {}, text));
    };
    if (f.back) {
      label(fb.back, "arrowLeft", f.back.label);
      fb.back.onclick = () => f.back!.onClick();
    }
    if (f.secondary) {
      label(fb.secondary, f.secondary.icon, f.secondary.label);
      fb.secondary.onclick = () => f.secondary!.onClick();
    }
    const n = f.next;
    const small = n.busy ? t("textShell.opensByItself") : n.what ? `${t("textShell.nextStep")} · ${n.what}` : t("textShell.nextStep");
    const next = fb.next;
    next.className = `tm-next${n.busy ? " busy" : ""}${n.finish ? " finish" : ""}`;
    next.disabled = !!(n.busy || n.disabled);
    if (n.busy) next.setAttribute("aria-busy", "true");
    else next.removeAttribute("aria-busy");
    const key = `${n.busy ? 1 : 0}|${small}|${n.step}|${n.finish ? 1 : 0}`;
    if (next.dataset.paint !== key) {
      next.dataset.paint = key;
      next.replaceChildren(
        ...(n.busy ? [h("span", { class: "tm-spinner", "aria-hidden": "true" })] : []),
        h("span", { class: "tm-next-lines" }, h("span", { class: "tm-next-what" }, small), h("span", { class: "tm-next-step" }, n.step)),
        inlineIcon(n.finish ? "check" : "arrowRight", 18),
      );
    }
    if (n.tip) next.dataset.tip = n.tip;
    else delete next.dataset.tip;
    next.onclick = () => {
      if (!n.busy && !n.disabled) n.onClick();
    };
    const want: HTMLElement[] = [];
    if (f.back) want.push(fb.back);
    want.push(fb.spacer);
    if (f.secondary) want.push(fb.secondary);
    want.push(next);
    if (want.length !== this.foot.children.length || want.some((el, i) => this.foot.children[i] !== el)) this.foot.replaceChildren(...want);
  }

  private readonly footButtons = {
    back: h("button", { type: "button", class: "tm-back", "data-act": "journey-back" }),
    spacer: h("div", { class: "spacer" }),
    secondary: h("button", { type: "button", class: "tm-secondary", "data-act": "journey-secondary" }),
    next: h("button", { type: "button", class: "tm-next", "data-act": "journey-next" }) as HTMLButtonElement,
  };
}

/** 00:41 (minutes and seconds, like the compact timeline). */
function mmss(tt: number): string {
  const s = Math.max(0, Math.floor(tt));
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

