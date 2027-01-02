/**
 * Edit with AI (docs/AI-JOURNEY.md): the full-screen workspace of the journey, built like Text
 * mode. The shell owns the header (leave, the trail, "+", the assistant), the footer, the draft
 * (history, persistence), the preview it moves in and out, and the server events; every screen
 * is a module that registers itself here and draws inside the main and side columns.
 */
import { draftBegun,
  addStep, afterTextEditor, draftProject, editorBase, editorProposals, handRanges, leftOut, markedStretch, newDraft, removeStep, stale, stations, storable, targetSeconds, textDoc, timelineKey, trail, value,
  type JourneyDraft, type JourneyScreenId,
} from "../../../../src/core/journey-draft.js";
import { PAUSE_CUT_DEFAULT } from "../../../../src/core/text-journey.js";
import { STEP_ORDER, shotsOf, stretchSpan, type JourneyStart, type StepId, type Stretch } from "../../../../src/core/journey.js";
import { resolveTimeline } from "../../../../src/core/timeline.js";
import { buildScript, type ScriptDoc, type ScriptSources } from "../../../../src/core/script.js";
import type { SourceInfo } from "../../../../src/core/timeline.js";
import { t, tn } from "../../../../src/i18n/index.js";
import type { ServerEvent } from "../../../../src/server/types.js";
import { ASPECT_SIZES, frameSize, type Project, type SubtitleStyle } from "../../../../src/schema/project.js";
import type { EditorStore } from "../../state/store.js";
import { api } from "../../api.js";
import { spinner } from "../ai-busy.js";
import { captionDraft } from "../caption-lines.js";
import { h } from "../dom.js";
import { iconButton, inlineIcon } from "../icons.js";
import { openMenu, type MenuItem } from "../menu.js";
import { NodeMover } from "../move-nodes.js";
import { player } from "../player.js";
import { fmtClock } from "../script-view.js";
import { ScriptCache, setTextPrefs, type AiTextLink, type PreviewMap, type TextPlayback } from "../text-mode.js";
import type { DockOptions } from "../chat.js";
import type { DraftHandles } from "../handles.js";
import { revise } from "./ask.js";
import { sourceMark } from "./source-mark.js";
import type { JourneyCtx, JourneyFooter, JourneyScreenModule, SettingsSection } from "./types.js";

export type { JourneyCtx, JourneyFooter, JourneyScreenModule } from "./types.js";

const STORE_KEY = "chrisCut.journeyDraft";
const DAY = 86_400_000;
const HISTORY = 50;
const JOIN_MS = 800;
const SAVE_MS = 400;
const STORE_MAX = 300_000;
/** How the person left the side column: its width, the assistant's height in it, the assistant minimised. */
const LAYOUT_KEY = "chrisCut.journeyLayout";
interface Layout {
  side?: number;
  talk?: number;
  min?: boolean;
}
function readLayout(): Layout {
  try {
    const raw = JSON.parse(localStorage.getItem(LAYOUT_KEY) ?? "{}") as Layout;
    const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
    return { side: num(raw?.side), talk: num(raw?.talk), min: raw?.min === true };
  } catch {
    return {};
  }
}
/** The side column's limits (px), and what the main column always keeps. */
const SIDE_MIN = 260;
const MAIN_MIN = 420;
const TALK_MIN = 150;
const SCREEN_MIN = 120;
const $ = (id: string) => document.getElementById(id) as HTMLElement;

export interface JourneyModeEnv {
  store: EditorStore;
  playback: Omit<TextPlayback, "onTime">;
  message(text: string, kind?: "error" | "warn" | "info"): void;
  fit(): void;
  previewProject(map: PreviewMap | null): void;
  /** Docks the assistant in `host` (a step's side column, or the overlay), or back with null. */
  dockAssistant(host: HTMLElement | null, o?: DockOptions): void;
  openSettings(section: SettingsSection): void;
  /** The selected clips (ids). */
  selection(): string[];
  /** The timeline's marks (I / O). */
  marks(): { in?: number; out?: number };
  /** The range this journey works on changed, or the journey opened or left: the chat's chip follows. */
  marksChanged(): void;
  /** Closes Text mode first (8.1). */
  closeText(): void;
  /** Opens the Text editor (after the journey left), e.g. `{ tab: "captions" }`. */
  openText(params: Record<string, unknown>): void;
  /** Opens the Text editor from the Text step with the journey's cuts as its proposals (11.5). */
  editText(link: AiTextLink): void;
  /** Opened or closed (the timeline's button repaints). */
  changed?(open: boolean): void;
  /** Left for the timeline after a build (8.4): the stretch of `run`. */
  landed?(run: string): void;
  /** Builds the edit (S9); set by the building screen. */
  chat: {
    newConversation(): Promise<boolean>;
    send(text: string, o: { journey?: import("../../api.js").JourneyBuild; refine?: string }): Promise<{ run?: string }>;
    stop(): Promise<void>;
    busy(): boolean;
  };
}

const screens = new Map<JourneyScreenId, JourneyScreenModule>();
export function registerJourneyScreen(m: JourneyScreenModule): void {
  screens.set(m.id, m);
}

type Builder = (ctx: JourneyCtx) => Promise<void>;
let builder: Builder | null = null;
/** The build (S9), registered by screens/building.ts. */
export function registerBuilder(b: Builder): void {
  builder = b;
}

/** The drafts kept in localStorage: `{ [file]: JourneyDraft }` (4.3). */
function readStored(): Record<string, JourneyDraft> {
  try {
    const raw = JSON.parse(localStorage.getItem(STORE_KEY) ?? "{}") as Record<string, JourneyDraft>;
    const now = Date.now();
    const out: Record<string, JourneyDraft> = {};
    for (const [file, d] of Object.entries(raw)) if (d && d.v === 1 && now - d.at < DAY) out[file] = d;
    return out;
  } catch {
    return {};
  }
}

export class JourneyMode {
  private open_ = false;
  private readonly root = $("journeyMode");
  private readonly mover = new NodeMover();
  private readonly head = h("header", { class: "jm-head" });
  private readonly titleEl = h("div", { class: "jm-title" });
  private readonly trailEl = h("nav", { class: "jm-trail", "aria-label": t("journey.trail") });
  private readonly assistBtn: HTMLButtonElement;
  private readonly bars = h("div", { class: "jm-bars" });
  private readonly main = h("main", { class: "jm-main" });
  private readonly side = h("aside", { class: "jm-side" });
  /** The screen's part of the side column; it scrolls, the assistant below it stays (17.3). */
  private readonly sideScroll = h("div", { class: "jm-side-scroll" });
  /** The assistant's place at the bottom of the side column, when the step has one. */
  private readonly talkSlot = h("div", { class: "jm-talk", "data-act": "journey-talk", hidden: true });
  /** The dividers: the side column's width, and the assistant's height inside it. */
  private readonly sideGrip = h("div", { class: "jm-divider side", role: "separator", tabindex: "0", "aria-orientation": "vertical", "data-act": "side-resize", "aria-label": t("journey.side.resize"), "data-tip": t("journey.side.resize") });
  private readonly talkGrip = h("div", { class: "jm-divider talk", role: "separator", tabindex: "0", "aria-orientation": "horizontal", "data-act": "talk-resize", "aria-label": t("journey.chat.resize"), "data-tip": t("journey.chat.resize"), hidden: true });
  private layout: Layout = readLayout();
  private readonly assist = h("aside", { class: "jm-assist", hidden: true });
  private readonly foot = h("footer", { class: "jm-foot", hidden: true });
  private readonly footBack = h("button", { type: "button", class: "btn jm-back", "data-act": "jm-back" }) as HTMLButtonElement;
  private readonly footRemove = h("button", { type: "button", class: "jm-remove", "data-act": "jm-remove" }) as HTMLButtonElement;
  private readonly footExtra = h("div", { class: "jm-foot-extra" });
  private readonly footCount = h("span", { class: "jm-count" });
  /** Back to the summary from a step opened from it: one click, not every step again (6.4). */
  private readonly footSummary = h("button", { type: "button", class: "btn jm-next", "data-act": "to-summary", hidden: true }) as HTMLButtonElement;
  private readonly footNext = h("button", { type: "button", class: "btn jm-next", "data-act": "jm-next" }) as HTMLButtonElement;
  private footer: JourneyFooter | null = null;

  private drafts: Record<string, JourneyDraft>;
  private past: JourneyDraft[] = [];
  private future: JourneyDraft[] = [];
  private lastPush: { key?: string; at: number } = { at: 0 };
  private saveTimer = 0;
  private start_: JourneyStart | null = null;
  private cache: ScriptCache;
  private scriptsVersion = 0;
  private docMemo: { project: unknown; media: unknown; req: unknown; v: number; doc: ScriptDoc } | null = null;
  private current: { id: JourneyScreenId; unmount: () => void; drop: (() => void)[] } | null = null;
  private eventFns = new Set<(ev: ServerEvent) => void>();
  private previewing: { captions: boolean; draft: boolean; onCaption?(patch: Partial<SubtitleStyle>): void } | null = null;
  /** The caption as it is being dragged on the preview: shown at once, in the draft when the drag ends. */
  private captionLive: Partial<SubtitleStyle> | null = null;
  private selected: string[] = [];
  /** Read-only review of an older stretch (18.2). */
  private stretch_: Stretch | null = null;
  private staleClosed: string | null = null;
  private assistOpen = false;
  /** The step's place for the assistant in the side column (`ctx.talk`), or null on a screen without one. */
  private talkPlace: { where: { step?: string }; placeholder: string } | null = null;
  /** The draft as it was when the person went back to a step after the build (18.1). */
  private reopenCopy: JourneyDraft | null = null;
  private focusBeat: string | null = null;
  private readonly footCancel = h("button", { type: "button", class: "btn jm-cancel", "data-act": "reopen-cancel", hidden: true }) as HTMLButtonElement;
  private readonly ctx: JourneyCtx;

  constructor(private readonly env: JourneyModeEnv) {
    this.drafts = readStored();
    // Closed or reloaded right after a change: the save that was waiting is made now.
    addEventListener("pagehide", () => this.open_ && this.saveNow());
    this.cache = new ScriptCache(() => {
      this.scriptsVersion++;
      this.docMemo = null;
      for (const fn of this.eventFns) fn({ type: "transcript", assetId: "" });
    });
    this.assistBtn = h("button", { type: "button", class: "btn sm jm-assist-btn", "data-act": "assistant", hidden: true }, inlineIcon("sparkle", 14), h("span", {}, t("journey.assistant"))) as HTMLButtonElement;
    this.assistBtn.onclick = () => this.toggleAssistant();
    const leave = iconButton("close", t("journey.leave"), () => this.leaveClick(leave), { cls: "flat", data: { act: "jm-leave" } });
    this.head.append(leave, this.titleEl, this.trailEl, this.assistBtn);
    this.side.append(this.sideGrip, this.sideScroll, this.talkGrip, this.talkSlot);
    this.bindDivider(this.sideGrip, "side");
    this.bindDivider(this.talkGrip, "talk");
    this.applyLayout();
    window.addEventListener("resize", () => {
      if (this.open_) this.applyLayout();
    });
    this.footSummary.onclick = () => this.go("summary");
    const body = h("div", { class: "jm-body" }, this.main, this.side, this.assist);
    this.footBack.onclick = () => (this.footer?.back ? this.footer.back.onClick() : this.back());
    this.footRemove.onclick = () => this.footer?.remove?.onClick();
    this.footNext.onclick = () => {
      const n = this.footer?.next;
      if (n && !n.busy && !n.disabled) n.onClick();
    };
    this.footCancel.textContent = t("journey.reopen.cancel");
    this.footCancel.onclick = () => {
      const c = this.reopenCopy;
      if (!c) return;
      this.reopenCopy = null;
      this.drafts[this.file] = { ...c, at: Date.now() };
      this.afterChange();
      this.go("review");
    };
    this.foot.append(this.footBack, this.footRemove, h("span", { class: "jm-foot-gap" }), this.footExtra, this.footCount, this.footCancel, this.footNext, this.footSummary);
    this.root.append(this.head, this.bars, body, this.foot);
    this.ctx = this.makeCtx();
    env.store.on((reason) => {
      if (!this.open_) return;
      if (reason === "project" || reason === "media") {
        this.docMemo = null;
        this.paintBars();
      }
    });
  }

  get isOpen(): boolean {
    return this.open_;
  }

  get screen(): JourneyScreenId | null {
    return this.open_ ? (this.current?.id ?? null) : null;
  }

  /** For tests (window.chrisCut.journey). */
  register(m: JourneyScreenModule): void {
    registerJourneyScreen(m);
  }

  private get file(): string {
    return this.env.store.snapshot?.file ?? "";
  }

  /** The draft of the open project (a new one when there is none). */
  draft(): JourneyDraft {
    let d = this.drafts[this.file];
    if (!d) {
      d = newDraft(this.file);
      this.drafts[this.file] = d;
    }
    return d;
  }

  /** A draft is kept for this project (the timeline's button shows a dot). */
  hasDraft(): boolean {
    const d = this.drafts[this.file];
    return !!d && draftBegun(d);
  }

  /** A build of this project's draft is running. */
  building(): boolean {
    return this.drafts[this.file]?.build?.state === "running";
  }

  // ------------------------------------------------------------ open / leave

  async open(o: { newVideo?: boolean; stretch?: string; fromText?: boolean } = {}): Promise<void> {
    const store = this.env.store;
    if (!store.project) return;
    this.env.closeText();
    await store.flush().catch(() => {});
    this.selected = this.env.selection();
    if (!this.open_) this.enter();
    this.stretch_ = null;
    void this.refreshStart();
    void this.loadScripts();
    if (o.stretch) {
      // Fetched again: the start read before a build does not list it.
      const list = await api.journeyStretches().then((r) => r.stretches, () => this.start_?.stretches ?? []);
      this.stretch_ = list.find((s) => s.run === o.stretch) ?? null;
      if (this.stretch_) return this.go("review");
    }
    let d = this.drafts[this.file];
    if (d && d.screen === "waiting") d = this.drafts[this.file] = { ...d, screen: "request" };
    if (o.fromText && d?.plan && !d.build) {
      // Back from the Text editor (11.5): the step starts again from the text as it was left there.
      const { doc } = textDoc(store.project, d, this.sources(), this.cache.scripts);
      d = this.drafts[this.file] = { ...afterTextEditor(d, doc, timelineKey(store.project)), screen: "text", at: Date.now() };
      this.docMemo = null;
      this.saveNow();
    }
    if (d?.screen === "building") {
      const run = await api.autoEdit().then((r) => r.run, () => null);
      const done = run && run.id === d.build?.run && run.state !== "running";
      if (done) d = this.drafts[this.file] = { ...d, screen: "review", build: { ...d.build!, state: run.state === "done" ? "done" : "stopped" } };
    }
    if (d && !d.plan && d.request.rangeFrom === "marks") {
      // A kept request on the marked range follows the marks as they are now, until a plan is made for it.
      const m = markedStretch(store.project, this.sources(), this.env.marks());
      const request = m
        ? { ...d.request, range: m.range, material: m.material }
        : { ...d.request, scope: "video" as const, range: undefined, rangeFrom: undefined, material: [...new Set(store.project.clips.map((c) => c.asset))] };
      d = this.drafts[this.file] = { ...d, request };
    }
    if (!d || !draftBegun(d)) {
      const p = store.project;
      const media = (type: string) => type === "video" || type === "audio" || type === "image";
      const onTl = [...new Set(p.clips.map((c) => c.asset))].filter((id) => p.assets.some((a) => a.id === id && media(a.type)));
      const newVideo = !!o.newVideo || !p.clips.length;
      const material = newVideo ? p.assets.filter((a) => media(a.type)).map((a) => a.id) : onTl;
      const marked = newVideo ? null : markedStretch(p, this.sources(), this.env.marks());
      d = marked
        ? newDraft(this.file, { at: this.env.playback.time(), scope: "stretch", range: marked.range, rangeFrom: "marks", material: marked.material })
        : newDraft(this.file, { newVideo: !!o.newVideo, at: this.env.playback.time(), scope: "video", material });
      this.drafts[this.file] = d;
    }
    this.past = [];
    this.future = [];
    // A kept draft reopens on the request with the "continue" bar (S1, control 16), unless it is building or reviewing.
    const to = d.screen === "building" || d.screen === "review" ? d.screen : o.fromText && d.plan ? "text" : "request";
    this.go(to);
  }

  private enter(): void {
    this.open_ = true;
    this.root.hidden = false;
    document.body.classList.add("journey");
    this.env.changed?.(true);
  }

  /** Leaves the journey (6.1): keeps the draft, deletes it, or goes to the timeline after a build. */
  leave(how: "keep" | "discard" | "timeline"): void {
    if (!this.open_) return;
    const d = this.drafts[this.file];
    this.unmount();
    this.closePreview();
    this.setAssistant(false);
    player.stop();
    document.querySelector(".jm-toast")?.remove();
    if (how === "discard" && d) {
      if (d.plan && !d.build) void api.journeyLeft(d.plan.id).catch(() => {});
      delete this.drafts[this.file];
    } else if (how === "timeline") {
      if (d) delete this.drafts[this.file];
    }
    const landed = how === "timeline" ? (this.stretch_?.run ?? d?.build?.run) : undefined;
    this.saveNow();
    this.root.hidden = true;
    document.body.classList.remove("journey");
    this.open_ = false;
    this.talkPlace = null;
    this.placeChat();
    this.stretch_ = null;
    this.env.changed?.(false);
    this.env.marksChanged();
    this.env.fit();
    if (landed) this.env.landed?.(landed);
  }

  /** The marked range this journey works on, as the marks its messages go with (undefined: it works on something else). */
  marks(): { in: number; out: number } | undefined {
    if (!this.open_ || this.stretch_) return undefined;
    const r = this.drafts[this.file]?.request;
    return r?.rangeFrom === "marks" && r.range ? { in: r.range.start, out: r.range.end } : undefined;
  }

  private leaveClick(anchor: HTMLElement): void {
    const d = this.draft();
    const screen = this.current?.id;
    if (this.stretch_) return this.leave("keep");
    if (screen === "building") return this.leave("keep");
    if (screen === "review") return this.leave("timeline");
    if (!draftBegun(d)) return this.leave("discard");
    const r = anchor.getBoundingClientRect();
    openMenu(r.left, r.bottom + 4, [
      { label: t("journey.leave.keep"), icon: "bookmark", run: () => this.leave("keep") },
      { label: t("journey.leave.discard"), icon: "trash", danger: true, run: () => this.leave("discard") },
    ]);
  }

  // ------------------------------------------------------------ screens

  go(id: JourneyScreenId): void {
    if (!this.open_) return;
    const m = screens.get(id);
    if (!m) return;
    this.unmount();
    if (id === "review" || id === "building" || id === "request") this.reopenCopy = null;
    if (!this.stretch_) {
      const d = this.draft();
      const visited = (STEP_ORDER as readonly string[]).includes(id) || id === "script" || id === "summary" ? { ...d.visited, [id]: true as const } : d.visited;
      this.drafts[this.file] = { ...d, screen: id, visited };
      this.scheduleSave();
    }
    this.root.dataset.screen = id;
    // Every screen sits in one centred column (.jm-page) inside the scrolling main.
    const screenEl = h("div", { class: `jm-page jm-page-${id}` });
    this.main.replaceChildren(screenEl);
    this.sideScroll.replaceChildren();
    this.main.scrollTop = 0;
    const drop: (() => void)[] = [];
    this.current = { id, unmount: () => {}, drop };
    this.talkPlace = null;
    this.paintHead();
    this.paintBars();
    try {
      this.current.unmount = m.mount({ main: screenEl, side: this.sideScroll }, this.ctx);
    } catch (e) {
      console.error(e);
      this.env.message((e as Error).message, "error");
    }
    this.placeChat();
    // Opening, the draft's own undo and "Redo this stretch" end here: the chat's chip follows.
    this.env.marksChanged();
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
    for (const fn of c.drop) fn();
    this.eventFns.clear();
    this.setFooter(null);
    this.closePreview();
  }

  next(): void {
    const ids = stations(this.draft());
    const at = this.current?.id ?? "request";
    // "Without …" takes the step being left out of the trail: the next one is the first after its place.
    const all = [...STEP_ORDER.filter((s) => s !== "text"), "summary"] as JourneyScreenId[];
    const to = ids.includes(at) ? ids[ids.indexOf(at) + 1] : at === "text" ? "script" : ids.find((x) => all.indexOf(x) > all.indexOf(at));
    if (to === "review" && !this.draft().build) {
      void this.build();
      return;
    }
    if (to) this.go(to);
  }

  back(): void {
    const ids = stations(this.draft());
    const i = ids.indexOf(this.current?.id ?? "request");
    if (i > 0) this.go(ids[i - 1]);
  }

  private async build(): Promise<void> {
    if (!builder) return;
    await builder(this.ctx);
  }

  /** The read-only stretch being reviewed (18.2), if any. */
  get stretch(): Stretch | null {
    return this.stretch_;
  }

  // ------------------------------------------------------------ the draft

  private update(fn: (d: JourneyDraft) => JourneyDraft, key?: string): void {
    const before = this.draft();
    const after = fn(before);
    if (after === before) return;
    const now = Date.now();
    const join = key && this.lastPush.key === key && now - this.lastPush.at < JOIN_MS;
    if (!join) {
      this.past.push(before);
      if (this.past.length > HISTORY) this.past.shift();
    }
    this.lastPush = { key, at: now };
    this.future = [];
    this.drafts[this.file] = { ...after, at: now };
    this.afterChange();
    if (before.request.range !== after.request.range) this.env.marksChanged();
  }

  private afterChange(): void {
    this.docMemo = null;
    this.env.changed?.(this.open_);
    this.scheduleSave();
    this.paintHead();
    this.paintBars();
    this.paintFooter();
    this.refreshPreview();
    for (const fn of this.eventFns) fn({ type: "journey-draft" } as unknown as ServerEvent);
  }

  /** Ctrl/Cmd+Z inside the journey (6.7): the draft's history, never the editor's. */
  undo(redo = false): void {
    if (this.current?.id === "building" || this.current?.id === "review" || this.stretch_) return;
    const from = redo ? this.future : this.past;
    const to = redo ? this.past : this.future;
    const d = from.pop();
    if (!d) return;
    to.push(this.draft());
    this.drafts[this.file] = d;
    this.lastPush = { at: 0 };
    this.afterChange();
    const id = this.current?.id;
    if (id) this.go(id);
  }

  private scheduleSave(): void {
    clearTimeout(this.saveTimer);
    this.saveTimer = window.setTimeout(() => this.saveNow(), SAVE_MS);
  }

  private saveNow(): void {
    clearTimeout(this.saveTimer);
    const now = Date.now();
    const out: Record<string, JourneyDraft> = {};
    for (const [file, d] of Object.entries(this.drafts)) if (now - d.at < DAY && (draftBegun(d) || d.build)) out[file] = storable(d);
    let json = JSON.stringify(out);
    if (json.length > STORE_MAX) json = JSON.stringify(this.drafts[this.file] ? { [this.file]: storable(this.drafts[this.file]) } : {});
    try {
      localStorage.setItem(STORE_KEY, json);
    } catch {
      /* QuotaExceededError: the draft lives in memory only */
    }
  }

  // ------------------------------------------------------------ data

  async refreshStart(): Promise<void> {
    try {
      this.start_ = await api.journeyStart();
    } catch (e) {
      this.start_ ??= null;
      if (this.open_) this.env.message((e as Error).message, "error");
    }
    for (const fn of this.eventFns) fn({ type: "journey-start" } as unknown as ServerEvent);
    this.paintHead();
  }

  async loadScripts(): Promise<void> {
    try {
      this.cache.setList(await api.transcripts());
    } catch {
      /* none */
    }
    await this.cache.load();
  }

  private sources(): Map<string, SourceInfo> {
    return new Map(Object.entries(this.env.store.media ?? {})) as Map<string, SourceInfo>;
  }

  private doc(): ScriptDoc {
    const p = this.env.store.project;
    const d = this.draft();
    const m = this.docMemo;
    if (m && m.project === p && m.media === this.env.store.media && m.req === d.request && m.v === this.scriptsVersion) return m.doc;
    const { doc } = textDoc(p, d, this.sources(), this.cache.scripts);
    this.docMemo = { project: p, media: this.env.store.media, req: d.request, v: this.scriptsVersion, doc };
    return doc;
  }

  private draftProject(p: Project, captions: boolean): Project {
    const d = this.draft();
    const s = { sources: this.sources(), scripts: this.cache.scripts };
    return draftProject(p, d, s, captions ? { captions: (q) => captionDraft(q, q.subtitles.style, s.sources, buildScript(q, s.sources, s.scripts)) } : {});
  }

  // ------------------------------------------------------------ preview

  private showPreview(host: HTMLElement, o: { captions?: boolean; onCaption?(patch: Partial<SubtitleStyle>): void } = {}): void {
    if (this.previewing) this.closePreview();
    const stage = h("div", { class: "jm-stage" });
    const play = h("div", { class: "jm-play" });
    host.append(stage, play);
    this.mover.move($("stage"), stage);
    this.mover.move($("captionBar"), stage);
    this.mover.move(document.querySelector<HTMLElement>(".center > .transport")!, play);
    const size = this.frame();
    stage.style.setProperty("--ar", String(size.width / size.height));
    const built = !!this.draft().build || !!this.stretch_;
    this.previewing = { captions: !!o.captions, draft: !built, ...(o.onCaption ? { onCaption: o.onCaption } : {}) };
    this.refreshPreview();
    this.env.fit();
  }

  /** The frame's size the preview shows: the draft's format, else the project's. */
  private frame(): { width: number; height: number } {
    const a = this.stretch_ || this.draft().build ? undefined : (value(this.draft(), "format.aspect") as keyof typeof ASPECT_SIZES | undefined);
    return (a && ASPECT_SIZES[a]) || frameSize(this.env.store.project);
  }

  /** The draft on the preview, drawn again after every change of it (a new map: the old one's picture is kept). */
  private refreshPreview(): void {
    const v = this.previewing;
    if (!v) return;
    const live = this.captionLive;
    this.env.previewProject(
      !v.draft
        ? null
        : (p) => {
            const q = this.draftProject(p, v.captions);
            return live ? { ...q, subtitles: { ...q.subtitles, style: { ...q.subtitles.style, ...live } } } : q;
          },
    );
  }

  /**
   * What the preview's handles may do while the journey shows it: before the build only the
   * caption moves, in the draft (Ctrl+Z here takes it back); nothing touches the project. Null: not ours.
   */
  previewHandles(): DraftHandles | null {
    const v = this.previewing;
    if (!this.open_ || !v) return null;
    const take = v.onCaption;
    if (!v.draft || !take) return {};
    return {
      caption: (patch, done) => {
        this.captionLive = done ? null : patch;
        if (done) take(patch);
        else this.refreshPreview();
      },
    };
  }

  // ------------------------------------------------------------ the side column's sizes

  private saveLayout(): void {
    try {
      localStorage.setItem(LAYOUT_KEY, JSON.stringify(this.layout));
    } catch {
      /* the sizes last this session */
    }
  }

  /** The kept sizes, inside what the window allows now (the kept value stays for a bigger window). */
  private applyLayout(): void {
    const { side, talk, min } = this.layout;
    const room = window.innerWidth - MAIN_MIN;
    if (side) this.side.style.width = `${Math.round(Math.max(SIDE_MIN, Math.min(side, room)))}px`;
    else this.side.style.removeProperty("width");
    const high = this.side.clientHeight - SCREEN_MIN;
    if (talk && !min) this.talkSlot.style.flex = `0 0 ${Math.round(high > TALK_MIN ? Math.min(talk, high) : talk)}px`;
    else this.talkSlot.style.removeProperty("flex");
    this.talkSlot.classList.toggle("min", !!min);
    this.talkGrip.hidden = this.talkSlot.hidden || !!min;
  }

  /** A divider dragged, or moved with the arrows; a double click puts the size back. */
  private bindDivider(el: HTMLElement, which: "side" | "talk"): void {
    const size = () => (which === "side" ? this.side.offsetWidth : this.talkSlot.offsetHeight);
    const set = (v: number) => {
      const most = which === "side" ? window.innerWidth - MAIN_MIN : this.side.clientHeight - SCREEN_MIN;
      this.layout = { ...this.layout, [which]: Math.max(which === "side" ? SIDE_MIN : TALK_MIN, Math.min(v, most)) };
      this.applyLayout();
      this.env.fit();
    };
    let from: { at: number; size: number } | null = null;
    const pos = (e: PointerEvent) => (which === "side" ? e.clientX : e.clientY);
    el.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      from = { at: pos(e), size: size() };
      el.setPointerCapture(e.pointerId);
      el.classList.add("on");
      e.preventDefault();
    });
    el.addEventListener("pointermove", (e) => {
      if (from) set(from.size + from.at - pos(e));
    });
    const end = () => {
      if (!from) return;
      from = null;
      el.classList.remove("on");
      this.saveLayout();
    };
    el.addEventListener("pointerup", end);
    el.addEventListener("pointercancel", end);
    el.addEventListener("dblclick", () => {
      this.layout = { ...this.layout, [which]: undefined };
      this.applyLayout();
      this.env.fit();
      this.saveLayout();
    });
    el.addEventListener("keydown", (e) => {
      const by = { ArrowLeft: 24, ArrowUp: 24, ArrowRight: -24, ArrowDown: -24 }[e.key];
      if (!by || (which === "side") !== /Left|Right/.test(e.key)) return;
      e.preventDefault();
      e.stopPropagation();
      set(size() + by);
      this.saveLayout();
    });
  }

  private toggleTalk(): void {
    this.layout = { ...this.layout, min: !this.layout.min };
    this.saveLayout();
    this.placeChat();
  }

  private closePreview(): void {
    if (!this.previewing) return;
    this.previewing = null;
    this.captionLive = null;
    this.env.previewProject(null);
    this.mover.restore();
    this.env.fit();
  }

  // ------------------------------------------------------------ the assistant drawer (17.3)

  private toggleAssistant(): void {
    this.setAssistant(!this.assistOpen);
  }

  setAssistant(on: boolean): void {
    if (on === this.assistOpen) return;
    this.assistOpen = on;
    this.assistBtn.classList.toggle("on", on);
    this.assistBtn.classList.remove("dot");
    this.placeChat();
  }

  /**
   * Where the assistant is (17.3): the same chat panel as everywhere, small in the step's side
   * column; bigger over the screen when expanded (or on a screen with no place for it, hidden
   * until the header's button opens it); back in its own column when the journey closes.
   */
  private placeChat(): void {
    this.assist.hidden = !this.assistOpen;
    const place = this.talkPlace;
    this.talkSlot.hidden = !place || this.assistOpen;
    if (!this.open_) return this.env.dockAssistant(null);
    const host = this.assistOpen || !place ? this.assist : this.talkSlot;
    this.env.dockAssistant(host, {
      compact: host !== this.assist,
      expand: { on: this.assistOpen, toggle: () => this.setAssistant(!this.assistOpen) },
      ...(host === this.talkSlot ? { minimise: { on: !!this.layout.min, toggle: () => this.toggleTalk() } } : {}),
      intercept: () => this.askChange(),
      placeholder: place && this.draft().plan && !this.draft().build ? place.placeholder : undefined,
    });
    this.applyLayout();
  }

  /** Before the build, a message in the assistant's box is a change to the plan (6.5); after it, an ordinary message. */
  private askChange(): ((text: string) => Promise<void>) | null {
    const d = this.draft();
    if (!this.open_ || !d.plan || d.build || this.stretch_) return null;
    const where = this.talkPlace?.where ?? {};
    return async (text) => {
      await revise(this.ctx, where, text);
    };
  }

  // ------------------------------------------------------------ events

  onEvent(ev: ServerEvent): void {
    if (!this.open_) return;
    if (ev.type === "transcript" && !ev.partial) {
      this.cache.onTranscript(ev.assetId);
      void this.cache.load();
    }
    if (ev.type === "learning" || ev.type === "memory") void this.refreshStart();
    if (ev.type === "chat" && this.draft().build && !this.assistOpen) {
      const e = ev.event as { type?: string; item?: { kind?: string } };
      if (e?.item?.kind === "question" || e?.item?.kind === "permission") {
        this.setAssistant(true);
      }
    }
    for (const fn of [...this.eventFns]) fn(ev);
  }

  /** The journey's keys (3.1): Ctrl/Cmd+Z, Ctrl/Cmd+Shift+Z, Ctrl/Cmd+Enter. True when taken. */
  handleKey(e: KeyboardEvent): boolean {
    if (!this.open_) return false;
    const mod = e.ctrlKey || e.metaKey;
    const el = e.target as HTMLElement;
    const typing = !!el.closest?.("input, textarea, [contenteditable=true]");
    if (mod && e.key === "Enter") {
      e.preventDefault();
      (this.footSummary.hidden ? this.footNext : this.footSummary).click();
      return true;
    }
    if (mod && !typing && (e.code === "KeyZ" || e.code === "KeyY")) {
      e.preventDefault();
      this.undo(e.code === "KeyY" || e.shiftKey);
      return true;
    }
    return false;
  }

  // ------------------------------------------------------------ painting

  /** The project file's name, as the header shows it. */
  private projectName(): string {
    const file = this.env.store.snapshot?.file ?? "";
    return file.split(/[\\/]/).pop()?.replace(/\.(chris|json)$/i, "") ?? "";
  }

  private paintHead(): void {
    if (!this.open_) return;
    const d = this.draft();
    const name = this.projectName();
    this.titleEl.replaceChildren(h("b", {}, d.newVideo ? t("journey.title.new") : t("journey.title")), name ? h("span", { class: "jm-title-proj" }, `· ${name}`) : "");
    const building = this.current?.id === "building";
    const built = !!d.build || !!this.stretch_;
    this.assistBtn.hidden = !built && !this.start_?.assistant;
    const list = this.stretch_ ? [{ id: "review" as const, state: "current" as const }] : trail(d);
    const els: HTMLElement[] = [];
    let n = 0;
    list.forEach((s, i) => {
      if (i > 0) els.push(h("span", { class: "jm-st-line" }));
      if (!d.plan && i === 1 && !this.stretch_) {
        els.push(h("span", { class: "jm-st-pending" }, t("journey.trail.pending")), h("span", { class: "jm-st-line" }));
      }
      n++;
      if (s.id === "summary" && d.plan && !building && !built && !this.stretch_ && leftOut(d).length) {
        const add = h("button", { type: "button", class: "jm-st-add", "data-act": "trail-add", "aria-label": t("journey.add.tip"), "data-tip": t("journey.add.tip") }, inlineIcon("plus", 13));
        add.onclick = () => this.addMenu(add);
        els.push(add, h("span", { class: "jm-st-line" }));
      }
      const back = s.id === "review" && s.state === "todo" && d.build?.state === "done" && this.unchangedSinceReopen();
      const disabled = building || (s.state !== "done" && !back);
      const b = h(
        "button",
        { type: "button", class: `jm-st ${s.state}`, "data-act": "trail-step", "data-step": s.id, disabled, ...(s.state === "todo" ? { "data-tip": t("journey.trail.todo") } : {}) },
        h("span", { class: "jm-st-n" }, s.state === "done" ? inlineIcon("check", 11) : String(n)),
        h("span", { class: "jm-st-name" }, t(`journey.step.${s.id}` as "journey.step.text")),
      );
      if (s.id === "text" && d.text.edited) b.append(h("span", { class: "jm-st-edited", "data-tip": t("journey.text.editedTip"), "aria-label": t("journey.text.editedTip") }, inlineIcon("pencil", 11)));
      if ("why" in s && s.why) {
        const m = sourceMark({ field: s.why.id, ctx: this.ctx, size: 12 });
        if (m) b.append(m);
      }
      b.onclick = () => {
        if (!disabled) this.go(s.id);
      };
      els.push(b);
    });
    this.trailEl.replaceChildren(...els);
  }

  /**
   * "Edit the text" (11.5): the project as it is now becomes the build's checkpoint ("Undo all"
   * goes back before the editor too), the material is placed and the word fixes applied (one
   * undo), and the Text editor opens with this step's cuts as its proposals; its one way out
   * applies what is struck and comes back here.
   */
  async editText(): Promise<void> {
    const d0 = this.draft();
    if (!d0.plan || d0.build || this.stretch_) return;
    const store = this.env.store;
    await store.flush().catch(() => {});
    try {
      await api.journeyHold(d0.plan.id);
    } catch (e) {
      this.env.message((e as Error).message, "error");
      return;
    }
    const s = { sources: this.sources(), scripts: this.cache.scripts };
    const { doc } = textDoc(store.project, d0, s.sources, s.scripts);
    const hand = handRanges(d0, doc);
    const base = editorBase(store.project, d0, s);
    if (base !== store.project && !store.apply(base)) {
      this.env.message(t("journey.textEditor.failed"), "error");
      return;
    }
    // Applied to the project now: the draft keeps the rest (the cuts become the editor's proposals).
    this.drafts[this.file] = { ...d0, text: { ...d0.text, fixes: [] }, captions: { ...d0.captions, breaks: [] }, at: Date.now() };
    const d = this.drafts[this.file];
    // The editor's pauses follow this step's (the last value chosen anywhere, D1).
    setTextPrefs({ pauseCut: Number(value(d, "text.pause") ?? PAUSE_CUT_DEFAULT) || PAUSE_CUT_DEFAULT });
    const link: AiTextLink = {
      title: this.projectName(),
      target: targetSeconds(d),
      jumpZoom: value(d, "text.jumpZoom") === "yes",
      proposals: (doc, scripts) => editorProposals(d, doc, scripts, hand),
      back: () => void this.open({ fromText: true }),
    };
    this.leave("keep");
    this.env.editText(link);
  }

  /** 18.1: a step again after the build, with a copy of the draft to put back. */
  reopen(screen: JourneyScreenId, beat?: string): void {
    if (this.draft().build) this.reopenCopy ??= this.draft();
    this.focusBeat = beat ?? null;
    this.go(screen);
  }

  /** Nothing changed since `reopen` (the trail may go back to the review). */
  private unchangedSinceReopen(): boolean {
    const c = this.reopenCopy;
    if (!c) return false;
    const strip = (d: JourneyDraft) => JSON.stringify({ ...d, screen: "", at: 0, visited: {} });
    return strip(c) === strip(this.draft());
  }

  /** "Redo this stretch" (18.2). */
  redoStretch(s: Stretch): void {
    const p = this.env.store.project;
    const resolved = resolveTimeline(p, this.sources(), { skipMissing: true }).clips;
    const tl = stretchSpan({ ...s, undone: undefined }, resolved.map((c) => ({ id: c.clip.id, start: c.start, end: c.end }))) ?? undefined;
    const material = [...new Set(p.clips.filter((c) => s.clips.includes(c.id)).map((c) => c.asset))];
    this.stretch_ = null;
    const d = newDraft(this.file, { scope: "stretch", at: tl?.start ?? 0, material, ...(tl && tl.end > tl.start ? { range: tl } : {}) });
    d.request.text = s.request;
    this.drafts[this.file] = d;
    this.past = [];
    this.future = [];
    this.go("request");
  }

  private addMenu(anchor: HTMLElement): void {
    const r = anchor.getBoundingClientRect();
    const items: MenuItem[] = leftOut(this.draft()).map((l) => ({
      label: `${t(`journey.step.${l.id}` as "journey.step.text")}${l.applicable ? (l.mode === "auto" ? ` — ${t("journey.add.auto")}` : l.why ? ` — ${l.why}` : "") : ` — ${t(`journey.cannot.${l.reason ?? "piece"}` as "journey.cannot.piece")}`}`,
      icon: l.applicable ? "plus" : "lock",
      disabled: !l.applicable,
      run: () => this.addStep(l.id),
    }));
    openMenu(r.left, r.bottom + 4, items);
  }

  /** "+": a step left out comes in, filled, and opens (6.3). */
  addStep(id: StepId): void {
    this.update((d) => addStep(d, id));
    this.go(id);
  }

  /** "Without …" (6.4). */
  removeStep(id: StepId): void {
    this.update((d) => removeStep(d, id));
  }

  private paintBars(): void {
    if (!this.open_) return;
    const d = this.draft();
    const bars: HTMLElement[] = [];
    const id = this.current?.id;
    if (id && id !== "request" && !this.stretch_ && stale(d, this.env.store.project) && this.staleClosed !== d.baseKey) {
      const again = h("button", { type: "button", class: "btn sm", "data-act": "stale-replan" }, t("journey.stale.replan"));
      again.onclick = () => {
        this.update((x) => ({ ...x, plan: null, script: null, baseKey: null }));
        this.go("waiting");
      };
      const close = iconButton("close", t("journey.close"), () => {
        this.staleClosed = d.baseKey;
        this.paintBars();
      }, { cls: "sm flat" });
      bars.push(h("div", { class: "jm-bar warn", "data-bar": "stale" }, inlineIcon("warning", 14), h("span", { class: "jm-bar-text" }, t("journey.stale")), again, close));
    }
    if (d.build?.state === "done" && id && id !== "review" && id !== "building" && !this.stretch_) {
      bars.push(h("div", { class: "jm-bar", "data-bar": "reopen" }, inlineIcon("info", 14), h("span", { class: "jm-bar-text" }, t("journey.reopen"))));
    }
    this.bars.replaceChildren(...bars);
  }

  private setFooter(f: JourneyFooter | null): void {
    this.footer = f;
    this.paintFooter();
  }

  private paintFooter(): void {
    const f = this.footer;
    this.foot.hidden = !f;
    if (!f) return;
    const ids = stations(this.draft());
    const i = ids.indexOf(this.current?.id ?? "request");
    const prev = f.back === null ? null : (f.back ?? (i > 0 ? { label: t(`journey.step.${ids[i - 1]}` as "journey.step.text"), onClick: () => this.back() } : null));
    this.footBack.hidden = !prev;
    if (prev) this.footBack.replaceChildren(inlineIcon("arrowLeft", 14), h("span", {}, prev.label));
    this.footRemove.hidden = !f.remove;
    if (f.remove) {
      this.footRemove.textContent = f.remove.label;
      this.footRemove.dataset.tip = f.remove.tip;
    }
    this.footExtra.replaceChildren(...(f.extra ? [f.extra] : []));
    const d = this.draft();
    const count = f.count ?? (d.script ? `${tn("journey.count.beats", shotsOf(d.script).length)} · ${fmtClock(d.script.seconds)}` : "");
    this.footCount.textContent = count;
    this.footCount.hidden = !count || !d.plan;
    const reopened = !!this.reopenCopy && !!d.build && this.current?.id !== "review" && this.current?.id !== "building";
    this.footCancel.hidden = !reopened || this.unchangedSinceReopen();
    const n = f.next;
    // The summary was seen: a step opened from it (or again) goes straight back; Next stays beside it, quieter.
    const at = this.current?.id;
    const toSummary = !!d.visited.summary && !!d.plan && !!at && at !== "summary" && ids.includes("summary") && i > 0 && i < ids.indexOf("summary") && !this.stretch_;
    const nextIsSummary = ids[i + 1] === "summary";
    this.footSummary.hidden = !toSummary || nextIsSummary;
    this.footSummary.disabled = !!n.disabled || !!n.busy;
    this.footSummary.replaceChildren(h("span", {}, t("journey.toSummary")), inlineIcon("arrowRight", 14));
    this.footNext.className = `btn jm-next${n.build ? " build" : ""}${this.footSummary.hidden ? "" : " quiet"}`;
    this.footNext.dataset.act = n.act ?? "jm-next";
    this.footNext.disabled = !!n.disabled;
    this.footNext.setAttribute("aria-busy", String(!!n.busy));
    if (n.tip) this.footNext.dataset.tip = n.tip;
    else delete this.footNext.dataset.tip;
    this.footNext.replaceChildren(...(n.busy ? [spinner(14)] : n.icon ? [inlineIcon(n.icon, 14)] : []), h("span", {}, n.label), ...(n.build || n.busy || n.icon ? [] : [inlineIcon("arrowRight", 14)]));
  }

  private flash(els: Iterable<Element | null | undefined>): void {
    for (const el of els) {
      if (!el) continue;
      el.classList.remove("jm-changed");
      void (el as HTMLElement).offsetWidth;
      el.classList.add("jm-changed");
      window.setTimeout(() => el.classList.remove("jm-changed"), 2500);
    }
  }

  // ------------------------------------------------------------ the context

  private makeCtx(): JourneyCtx {
    const self = this;
    const env = this.env;
    return {
      store: env.store,
      draft: () => this.draft(),
      update: (fn, key) => this.update(fn, key),
      go: (s) => this.go(s),
      next: () => this.next(),
      back: () => this.back(),
      setFooter: (f) => this.setFooter(f),
      scripts: (): ScriptSources => this.cache.scripts,
      loadScripts: () => this.loadScripts(),
      sources: () => this.sources(),
      doc: () => this.doc(),
      project: () => (this.draft().build || this.stretch_ ? env.store.project : this.draftProject(env.store.project, !!this.previewing?.captions)),
      playback: {
        ...env.playback,
        onTime: (fn) => {
          let raf = 0;
          let last = -1;
          const tick = () => {
            const tt = env.playback.time();
            if (tt !== last) fn((last = tt));
            raf = requestAnimationFrame(tick);
          };
          raf = requestAnimationFrame(tick);
          return () => cancelAnimationFrame(raf);
        },
      },
      message: (text, kind) => env.message(text, kind),
      onEvent: (fn) => {
        this.eventFns.add(fn);
        return () => this.eventFns.delete(fn);
      },
      start: () => this.start_,
      refreshStart: () => this.refreshStart(),
      openSettings: (s) => env.openSettings(s),
      canAsk: () => !!self.start_?.assistant && !env.chat.busy() && self.draft().build?.state !== "running",
      showPreview: (host, o) => this.showPreview(host, o),
      build: () => this.build(),
      selection: () => this.selected,
      marks: () => env.marks(),
      leave: (how) => this.leave(how),
      flash: (els) => this.flash(els),
      chat: env.chat,
      stretch: () => this.stretch_,
      addStep: (id) => this.addStep(id),
      removeStep: (id) => this.removeStep(id),
      setAssistant: (on) => this.setAssistant(on),
      talk: (o) => {
        this.talkPlace = o;
        this.placeChat();
      },
      reopen: (screen, beat) => this.reopen(screen, beat),
      takeFocus: () => {
        const b = this.focusBeat;
        this.focusBeat = null;
        return b;
      },
      openText: (params) => {
        this.leave("keep");
        env.openText(params);
      },
      editText: () => this.editText(),
      redoStretch: (s) => this.redoStretch(s),
    };
  }

  /** The env's chat, for the building and review screens. */
  get chat(): JourneyModeEnv["chat"] {
    return this.env.chat;
  }

  /** The content key of the project now (the build's base). */
  baseKey(): string {
    return timelineKey(this.env.store.project);
  }
}
