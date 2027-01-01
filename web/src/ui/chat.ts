/**
 * Chat panel: a front end for Claude Code running on the user's machine (the
 * local server drives the CLI). This panel shows the conversation live from
 * the WebSocket events, sends messages with the editor context (exact time,
 * selection, in/out marks; the server adds what is on screen) and answers
 * the agent's permission requests (deleting files, changing things outside
 * the project).
 *
 * One panel, wherever it shows: its usual column next to the timeline, or
 * docked in another screen (the Text screen) with `dock(host)`, which
 * moves this very DOM there and back (same input, history and state). Docked,
 * it tells the server which screen it is in (each screen keeps its last
 * conversation; the first visit to the Text screen starts an empty one)
 * and sends that screen with every message, with the Text workspace's screen
 * (`textScreen`, from the env's context) so the model knows the step.
 */
import { iconButton, inlineIcon, setIcon } from "./icons.js";
import type { AgentId, AgentStatus, ChatContext, ChatEvent, ChatItem, ChatScreen, ChatSessionInfo, ChatState } from "../../../src/server/types.js";
import { timecode } from "../../../src/core/describe-moment.js";
import { api, type JourneyBuild } from "../api.js";
import { thinkingEl, toolEl, updateThinking } from "./chat-steps.js";
import { splitError } from "./error-text.js";
import { h } from "./dom.js";
import { fmtDate, t, tn } from "../../../src/i18n/index.js";
import type { AutoEditOptions } from "../../../src/core/auto-edit.js";
import { autoEditMark } from "./auto-edit.js";
import { chatExamples, type ChatExampleContext } from "../../../src/core/chat-examples.js";
import { memoryTags, scopeMark } from "./memory-tags.js";
import { guideIsEmpty } from "../../../src/core/anim-guide.js";
import { AnimGuide, guideTagsEl } from "./anim-guide.js";
import { markdown } from "./markdown.js";
import { parseTimeLink, type TimeLink } from "../../../src/core/time-link.js";
import { frameShotName, markedPictureName, type Mark, type Size } from "../../../src/core/markup.js";
import { openMarkup, type MarkupResult } from "./markup/markup-dialog.js";
import { openImageViewer, type ViewerImage } from "./markup/image-viewer.js";

export { markdown };

export interface ChatEnv {
  context(): ChatContext;
  message(text: string, kind?: "error" | "warn" | "info"): void;
  /** Opens Settings (at the assistants, or at the transcription keys). */
  openSettings?(section?: "assistentes" | "transcricao" | "memorias"): void;
  /** What the start screen's examples are chosen from (the project, its media, what is ready here). */
  examples?(): ChatExampleContext | null;
  /** A time link the assistant wrote was clicked (src/core/time-link.ts): put the playhead there. */
  seekLink?(link: TimeLink): void;
  /** The marked range as the timeline shows it, with its label (main.ts formats the times). */
  markedRange?(): { label: string } | null;
  /** A time as the editor writes it (the range a sent message went with). */
  timeLabel?(t: number): string;
  /** The project's frame rate (names of marked frames). */
  fps?(): number;
  /** Shows the panel (its column, or the Text mode's assistant) and focuses it. */
  reveal?(): void;
}

/** A pending attachment; a picture drawn on keeps its marks (editable until the message is sent). */
interface Attached {
  path: string;
  name: string;
  markup?: { original: string; marks: Mark[]; time?: number; size: Size };
  /** Bumped when the file is written over, so its thumbnail is read again. */
  v?: number;
}

const PICTURE = /\.(png|jpe?g|gif|webp)$/i;
/** URL of a picture of the attachments folder. */
const attachmentUrl = (rel: string, v?: number) => `/api/chat/file?path=${encodeURIComponent(rel)}${v ? `&v=${v}` : ""}`;
/** "00:02:27" of a time. */
function hms(sec: number): string {
  const x = Math.max(0, Math.floor(sec));
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(Math.floor(x / 3600))}:${p(Math.floor(x / 60) % 60)}:${p(x % 60)}`;
}

/**
 * A picture of the chat with its hover actions (pencil, expand; remove for a pending one). The
 * actions are read by one delegated listener (`data-act`, `data-src`), so no state lives in this DOM.
 */
function pictureEl(src: string, o: { label?: string; time?: number; pending?: number; remove?: () => void } = {}): HTMLElement {
  const data: Record<string, string> = { src, ...(o.label ? { label: o.label } : {}), ...(o.pending !== undefined ? { pending: String(o.pending) } : {}) };
  const btn = (icon: string, tip: string, act: string) => iconButton(icon, tip, undefined, { cls: "sm", data: { act, ...data } });
  return h(
    "div",
    { class: "chat-img", ...(o.pending !== undefined ? { "data-pending": String(o.pending) } : {}) },
    h("img", { src, alt: o.label ?? "", "data-act": "img-view", "data-src": src, ...(o.label ? { "data-label": o.label } : {}), ...(o.pending !== undefined ? { "data-pending": String(o.pending) } : {}) }),
    typeof o.time === "number" ? h("span", { class: "ci-time" }, hms(o.time)) : null,
    h(
      "div",
      { class: "ci-acts" },
      btn("pencil", t("markup.edit"), "img-edit"),
      btn("expand", t("markup.expand"), "img-view"),
      o.remove ? iconButton("close", t("markup.remove"), () => o.remove!(), { cls: "sm", data: { act: "img-remove" } }) : null,
    ),
  );
}

/** The hook another screen calls to host the assistant (the same panel, moved in and back out). */
export interface AssistantDock {
  enter(host: HTMLElement): void;
  leave(): void;
}

const CONFIGURE = "__configurar";
/** Events kept to apply over a conversation that arrives older than them. */
const HEARD_MAX = 2000;
/** Docked on the Text screen: "1" collapsed, "0" expanded (expanded the first time). */
const TEXT_COLLAPSED = "chrisCut.textAssistantCollapsed";

/**
 * How another screen docks the panel (Edit with AI's side column and its overlay, docs/AI-JOURNEY.md 17.3):
 * `compact` draws it smaller in a narrow place; `expand` adds the button that moves it to the
 * bigger place and back; `minimise` adds the one that leaves only the panel's head; `intercept` takes a message written in the box before it goes to the
 * assistant (the journey's change to its plan before the build), or null to send it as usual;
 * `placeholder` replaces the box's hint.
 */
export interface DockOptions {
  compact?: boolean;
  expand?: { on: boolean; toggle(): void };
  minimise?: { on: boolean; toggle(): void };
  intercept?: () => ((text: string) => Promise<void>) | null;
  placeholder?: string;
}

export class ChatPanel {
  private root = h("div", { class: "chat" });
  private list = h("div", { class: "chat-list" });
  private input = h("textarea", { rows: 2, placeholder: t("chat.placeholder") });
  private send = iconButton("send", t("chat.send"), () => void (this.state?.busy ? api.chatStop() : this.submit()), { cls: "primary chat-send", key: "Enter" });
  private agent = h("select", { class: "chat-agent", "data-tip": t("chat.assistant") });
  private title = h("span", { class: "chat-title-name" }, "Claude");
  private model = h("select", { class: "chat-model", "data-tip": t("chat.model") });
  private effort = h("select", { class: "chat-effort", "data-tip": t("chat.effortTip") });
  private files = h("input", { type: "file", multiple: true, hidden: true });
  private chips = h("div", { class: "chat-files", hidden: true });
  /** The marked range that goes with the next message. */
  private rangeChip = h("div", { class: "chat-range", hidden: true, "data-tip": t("chat.rangeTip") });
  private rangeLabel = "";
  /** Files attached to the next message (uploaded to the project's attachments folder). */
  private attached: Attached[] = [];
  /** The markup window is open (one at a time). */
  private marking = false;
  private uploading = 0;
  private state: ChatState | null = null;
  private els: HTMLElement[] = [];
  /** Runs of tool steps the user expanded (by the index of their first item). */
  private openRuns = new Set<number>();
  /** "Sign in" notice when Claude Code is not connected to an account. */
  private loginNote = h("div", { class: "chat-login", hidden: true });
  /** History of conversations (replaces the conversation while open). */
  private history = h("div", { class: "chat-history", hidden: true });
  private historyBtn!: HTMLButtonElement;
  private scope: "project" | "all" = "project";
  /** Where the panel lives when it is not docked elsewhere. */
  private readonly home: HTMLElement;
  /** The screen the panel is in (the timeline's column, or docked on the Text screen). */
  private screen: ChatScreen = "timeline";
  private dockHost: HTMLElement | null = null;
  private screenChip = h("span", { class: "chat-screen-chip", hidden: true, "data-tip": t("chat.screenTextTip") }, inlineIcon("transcript", 12), h("span", {}, t("chat.screenText")));
  /** A place above the conversation for another feature's card (auto edit: web/src/ui/auto-edit.ts). */
  readonly slot = h("div", { class: "chat-slot" });
  /** Called when the assistant starts or ends a turn. */
  onBusy?: (busy: boolean) => void;
  /** The animation guide ("Create animation" on the timeline): options to mark, in place of the conversation while open. */
  private guide: AnimGuide = new AnimGuide({
    blocked: (section, option) => this.guideBlocked(section, option),
    changed: () => this.input.focus(),
    close: () => this.setGuideOpen(false),
  });
  private guideBtn = iconButton("motion", t("animGuide.options"), () => this.setGuideOpen(this.guide.panel.hidden), { cls: "sm flat chat-guide-btn", data: { act: "guide" } });
  private collapseBtn = iconButton("right", t("chat.collapse"), () => this.setCollapsed(!this.root.classList.contains("collapsed")), { cls: "sm flat chat-collapse", data: { act: "collapse" } });
  private minBtn = iconButton("down", t("journey.chat.minimise"), () => this.dockOpts.minimise?.toggle(), { cls: "sm flat chat-min", data: { act: "chat-min" } });
  private expandBtn = iconButton("expand", t("journey.ask.open"), () => this.dockOpts.expand?.toggle(), { cls: "sm flat chat-expand", data: { act: "chat-expand" } });
  private dockOpts: DockOptions = {};
  /** A message taken by `DockOptions.intercept` is on its way. */
  private intercepting = false;

  constructor(host: HTMLElement, private readonly env: ChatEnv) {
    this.home = host;
    this.collapseBtn.hidden = true;
    this.expandBtn.hidden = true;
    this.minBtn.hidden = true;
    const head = h(
      "div",
      { class: "chat-head" },
      h("span", { class: "chat-title" }, inlineIcon("spark", 15), this.title),
      this.screenChip,
      h("div", { class: "spacer" }),
      (this.historyBtn = iconButton("history", t("chat.history"), () => void this.toggleHistory(), { cls: "sm flat chat-history-btn" })),
      iconButton("newChat", t("chat.newChat"), () => void this.reset(), { cls: "sm flat" }),
      this.collapseBtn,
      this.minBtn,
      this.expandBtn,
    );
    this.agent.addEventListener("change", () => void this.switchAgent(this.agent.value));
    this.model.addEventListener("change", () => void this.configure({ model: this.model.value }));
    this.effort.addEventListener("change", () => void this.configure({ effort: this.effort.value }));
    reuseHook = (text) => {
      this.input.value = text;
      this.autosize();
      this.input.focus();
    };
    this.input.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        void this.submit();
      } else if (e.key === "Escape") this.input.blur();
      else if ((e.key === "ArrowUp" || e.key === "ArrowDown") && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey) this.historyKey(e);
    });
    this.input.addEventListener("input", () => this.autosize());
    this.input.addEventListener("paste", (e) => {
      const list = [...(e.clipboardData?.files ?? [])];
      if (list.length) {
        e.preventDefault();
        void this.attach(list);
      }
    });
    this.files.addEventListener("change", () => {
      void this.attach([...(this.files.files ?? [])]);
      this.files.value = "";
    });
    const composer = h(
      "div",
      { class: "chat-composer" },
      this.guide.tags,
      this.chips,
      this.rangeChip,
      this.input,
      h(
        "div",
        { class: "chat-bar" },
        iconButton("attach", t("chat.attach"), () => this.files.click(), { cls: "sm flat chat-attach" }),
        iconButton("markFrame", t("markup.button"), () => this.markFrameHook?.(), { cls: "sm flat chat-mark", key: "P", data: { act: "mark-frame" } }),
        this.guideBtn,
        this.agent,
        this.model,
        this.effort,
        h("span", { class: "spacer" }),
        this.send,
      ),
      this.files,
    );
    // Drop files anywhere on the panel.
    this.root.addEventListener("dragover", (e) => {
      if (!e.dataTransfer?.types.includes("Files")) return;
      e.preventDefault();
      this.root.classList.add("drop");
    });
    this.root.addEventListener("dragleave", (e) => {
      if (!this.root.contains(e.relatedTarget as Node)) this.root.classList.remove("drop");
    });
    this.root.addEventListener("drop", (e) => {
      this.root.classList.remove("drop");
      const list = [...(e.dataTransfer?.files ?? [])];
      if (!list.length) return;
      e.preventDefault();
      e.stopPropagation();
      void this.attach(list);
    });
    this.composer = composer;
    this.root.append(head, this.loginNote, this.slot, this.list, this.guide.panel, this.history, composer);
    // A time link in an answer ("[0:04.4](#t=4.4)") puts the playhead there instead of following the fragment.
    this.list.addEventListener("click", (e) => {
      const a = (e.target as HTMLElement | null)?.closest?.("a.time-link") as HTMLAnchorElement | null;
      if (!a) return;
      e.preventDefault();
      const link = parseTimeLink(a.dataset.timeLink ?? "");
      if (link) this.env.seekLink?.(link);
    });
    // The pictures of the conversation and of the composer: the bigger view and the markup window.
    for (const el of [this.list, this.chips]) el.addEventListener("click", (e) => this.pictureClick(e));
    openSettingsHook = () => this.openSettings();
    openMemoriesHook = () => this.env.openSettings?.("memorias");
    memoryErrorHook = (message) => this.env.message(t("memory.error", { message }), "error");
    host.appendChild(this.root);
    void this.load();
  }

  private composer!: HTMLElement;

  // ------------------------------------------------------------ docking

  /** The screen the panel is in now. */
  get where(): ChatScreen {
    return this.screen;
  }

  /**
   * Moves this panel (its very DOM: same input, history, state) into `host`, another
   * screen's place for the assistant, or back to its column with null. The server
   * switches to that screen's last conversation (an empty one the first time in
   * the Text screen), and every message carries the screen.
   */
  async dock(host: HTMLElement | null, o: { context?: Exclude<ChatScreen, "timeline"> } & DockOptions = {}): Promise<void> {
    const screen: ChatScreen = host ? (o.context ?? "text") : "timeline";
    if (this.dockHost && this.dockHost !== host) this.dockHost.classList.remove("assistant-collapsed");
    this.dockHost = host;
    (host ?? this.home).appendChild(this.root);
    this.root.classList.toggle("docked", !!host);
    document.body.classList.toggle("assistant-docked", !!host);
    this.screenChip.hidden = screen !== "text";
    // Collapsing to a strip is the Text screen's; another screen may give a bigger place instead.
    this.collapseBtn.hidden = screen !== "text";
    this.dockOpts = host ? { compact: o.compact, expand: o.expand, minimise: o.minimise, intercept: o.intercept, placeholder: o.placeholder } : {};
    this.root.classList.toggle("compact", !!this.dockOpts.compact);
    const min = this.dockOpts.minimise;
    this.minBtn.hidden = !min;
    this.root.classList.toggle("minimised", !!min?.on);
    if (min) {
      setIcon(this.minBtn, min.on ? "up" : "down");
      const tip = min.on ? t("journey.chat.restore") : t("journey.chat.minimise");
      this.minBtn.dataset.tip = tip;
      this.minBtn.setAttribute("aria-label", tip);
      this.minBtn.setAttribute("aria-expanded", String(!min.on));
    }
    this.expandBtn.hidden = !this.dockOpts.expand;
    if (this.dockOpts.expand) {
      const on = this.dockOpts.expand.on;
      setIcon(this.expandBtn, on ? "shrink" : "expand");
      const tip = on ? t("journey.ask.shrink") : t("journey.ask.open");
      this.expandBtn.dataset.tip = tip;
      this.expandBtn.setAttribute("aria-label", tip);
      this.expandBtn.setAttribute("aria-expanded", String(on));
    }
    this.input.placeholder = this.dockOpts.placeholder ?? t("chat.placeholder");
    // Expanded the first time; then as the person left it.
    this.setCollapsed(screen === "text" && localStorage.getItem(TEXT_COLLAPSED) === "1", false);
    if (screen === this.screen) return;
    this.screen = screen;
    try {
      this.setState(await api.chatScreen(screen));
    } catch (e) {
      this.env.message(t("chat.error", { message: (e as Error).message }), "error");
    }
  }

  /** Docked: collapsed to a thin strip, or expanded (remembered for the next visit). */
  private setCollapsed(on: boolean, remember = true): void {
    this.root.classList.toggle("collapsed", on);
    this.dockHost?.classList.toggle("assistant-collapsed", on);
    setIcon(this.collapseBtn, on ? "left" : "right");
    const tip = on ? t("chat.expand") : t("chat.collapse");
    this.collapseBtn.dataset.tip = tip;
    this.collapseBtn.setAttribute("aria-label", tip);
    this.collapseBtn.setAttribute("aria-expanded", String(!on));
    if (remember && this.dockHost) localStorage.setItem(TEXT_COLLAPSED, on ? "1" : "0");
    if (!on && remember) this.input.focus();
  }

  private timeLabel = (x: number): string => this.env.timeLabel?.(x) ?? timecode(x);

  /** The marks changed: the composer says which range goes with the message. */
  marksChanged(): void {
    const label = this.env.markedRange?.()?.label ?? "";
    if (label === this.rangeLabel) return;
    this.rangeLabel = label;
    this.rangeChip.hidden = !label;
    this.rangeChip.replaceChildren(...(label ? [inlineIcon("markIn", 10), h("span", {}, label), inlineIcon("markOut", 10)] : []));
  }

  /** The editor context of a message, plus the screen when docked (and which Text screen; only there). */
  private context(): ChatContext {
    const { textScreen, ...c } = this.env.context();
    return this.screen === "timeline" ? c : { ...c, screen: this.screen, ...(this.screen === "text" && textScreen ? { textScreen } : {}) };
  }

  // ------------------------------------------------------------ animation guide

  /**
   * A new animation: a new conversation (the current one stays in the history)
   * with the guide open in its place. While a turn runs the conversation is
   * left alone: the guide opens over it, for the next message.
   */
  async newAnimation(): Promise<void> {
    this.focus();
    if (!(await this.newConversation())) return;
    this.guide.reset();
    this.setGuideOpen(true);
  }

  /**
   * A new conversation for a job of its own (an animation, an auto edit): the current one stays in
   * the history. While a turn runs the conversation is left alone. False when it could not start.
   */
  async newConversation(): Promise<boolean> {
    if (this.state?.busy || !this.state?.items.length) return true;
    try {
      await this.reset();
      return true;
    } catch (e) {
      this.env.message(t("chat.error", { message: (e as Error).message }), "error");
      return false;
    }
  }

  /** Called when the animation guide opens (another card over the conversation gives way to it). */
  onGuideOpen?: () => void;

  /** Closes the animation guide, when it is open (the auto edit card takes its place). */
  closeGuide(): void {
    if (!this.guide.panel.hidden) this.setGuideOpen(false);
  }

  private setGuideOpen(on: boolean): void {
    if (on && !this.history.hidden) void this.toggleHistory(false);
    if (on) this.onGuideOpen?.();
    this.guide.panel.hidden = !on;
    this.root.classList.toggle("show-guide", on);
    this.guideBtn.classList.toggle("on", on);
    this.guideBtn.setAttribute("aria-pressed", String(on));
    this.setPlaceholder();
    if (on) this.input.focus();
  }

  private setPlaceholder(): void {
    this.input.placeholder = this.guide.panel.hidden ? t("chat.placeholderAgent", { agentName: this.agentName() }) : t("animGuide.placeholder");
  }

  /** An option that needs something the editor does not have now: says what, and stops the click. */
  private async guideBlocked(section: string, option: string): Promise<boolean> {
    const c = this.env.context();
    let why = "";
    if (section === "duration" && option === "range" && (c.marks?.in === undefined || c.marks?.out === undefined)) why = t("animGuide.noRange");
    else if (section === "duration" && option === "clip" && (c.selection as { kind?: string } | null | undefined)?.kind !== "clip") why = t("animGuide.noClip");
    else if (section === "sound" && option === "narration") {
      const s = await api.settings().catch(() => null);
      if (s && !s.elevenLabsKeys.length) {
        this.env.message(t("animGuide.noKey"), "warn");
        this.env.openSettings?.("transcricao");
        return true;
      }
    }
    if (why) this.env.message(why, "warn");
    return !!why;
  }

  // ------------------------------------------------------------ history

  private async toggleHistory(show = this.history.hidden): Promise<void> {
    if (show) this.setGuideOpen(false);
    this.history.hidden = !show;
    this.root.classList.toggle("show-history", show);
    this.historyBtn.classList.toggle("on", show);
    if (show) await this.renderHistory();
  }

  private async renderHistory(): Promise<void> {
    const tab = (scope: "project" | "all", label: string) =>
      h("button", { class: `chat-scope${this.scope === scope ? " on" : ""}`, "aria-pressed": String(this.scope === scope), onclick: () => ((this.scope = scope), void this.renderHistory()) }, label);
    const head = h(
      "div",
      { class: "chat-history-head" },
      h("b", {}, t("chat.history")),
      h("div", { class: "chat-scopes" }, tab("project", t("chat.thisProject")), tab("all", t("chat.allProjects"))),
      h("span", { class: "spacer" }),
      iconButton("close", t("chat.backToChat"), () => void this.toggleHistory(false), { cls: "sm flat" }),
    );
    this.history.replaceChildren(head, h("div", { class: "chat-history-empty" }, t("chat.loading")));
    let list: ChatSessionInfo[];
    try {
      list = await api.chatSessions(this.scope);
    } catch (e) {
      this.env.message(t("chat.error", { message: (e as Error).message }), "error");
      return;
    }
    const rows = list.map((s) => this.sessionRow(s));
    let lastProject = "";
    const body: HTMLElement[] = [];
    for (const [i, s] of list.entries()) {
      if (this.scope === "all" && s.project.dir !== lastProject) {
        lastProject = s.project.dir;
        body.push(h("div", { class: "chat-history-project", title: s.project.dir }, s.project.here ? t("chat.projectHere", { name: s.project.name }) : s.project.name));
      }
      body.push(rows[i]);
    }
    this.history.replaceChildren(head, ...(body.length ? body : [h("div", { class: "chat-history-empty" }, t("chat.noSessions"))]));
  }

  private agentLabel(id: AgentId): string {
    return this.state?.agents.find((a) => a.id === id)?.name ?? id;
  }

  private sessionRow(s: ChatSessionInfo): HTMLElement {
    // The ready assistants, and the conversation's own (like the picker below).
    const ready = (this.state?.agents ?? []).filter((a) => a.ready || a.id === s.agent);
    const cont = h(
      "select",
      { class: "chat-continue", "aria-label": t("chat.continueWith"), "data-tip": t("chat.continueTip") },
      h("option", { value: "" }, t("chat.continueWith")),
      ...ready.map((a) => h("option", { value: a.id }, a.ready ? a.name : t("chat.notConfigured", { name: a.name }))),
    );
    cont.addEventListener("click", (e) => e.stopPropagation());
    cont.addEventListener("change", () => {
      const agent = cont.value as AgentId;
      if (agent) void this.sessionAction(() => api.chatContinue(s.id, agent, s.project.here ? undefined : s.project.dir));
    });
    const when = fmtDate(s.updated, { dateStyle: "short", timeStyle: "short" });
    return h(
      "div",
      {
        class: `chat-session${s.current ? " current" : ""}`,
        role: "button",
        tabindex: 0,
        "data-session": s.id,
        "data-tip": s.project.here ? t("chat.openTip") : t("chat.openOtherTip"),
        onclick: () => void this.sessionAction(() => api.chatOpen(s.id, s.project.here ? undefined : s.project.dir)),
        onkeydown: (e: KeyboardEvent) => e.key === "Enter" && (e.currentTarget as HTMLElement).click(),
      },
      h(
        "div",
        { class: "chat-session-main" },
        h("div", { class: "chat-session-title" }, s.title || t("chat.untitled"), s.current ? h("span", { class: "chat-session-badge" }, t("chat.openNow")) : null),
        h("div", { class: "chat-session-meta" }, [s.agents.map((a) => this.agentLabel(a)).join(" → "), when, tn("chat.nMessages", s.messages)].join(" · ")),
      ),
      h(
        "div",
        { class: "chat-session-actions" },
        cont,
        s.project.here
          ? iconButton("trash", t("chat.deleteSession"), (e) => {
              e.stopPropagation();
              if (confirm(t("chat.deleteConfirm"))) void this.sessionAction(() => api.chatDelete(s.id), true);
            }, { cls: "sm flat" })
          : null,
      ),
    );
  }

  private async sessionAction(fn: () => Promise<ChatState>, stay = false): Promise<void> {
    try {
      this.setState(await fn());
      if (stay) await this.renderHistory();
      else await this.toggleHistory(false);
    } catch (e) {
      this.env.message(t("chat.error", { message: (e as Error).message }), "error");
    }
  }

  private autosize(): void {
    this.input.style.height = "auto";
    this.input.style.height = `${Math.min(200, this.input.scrollHeight)}px`;
  }

  /** Uploads files to the project's attachments folder (named in the app's language); they go with the next message. */
  private async attach(list: File[]): Promise<void> {
    for (const f of list) {
      this.uploading++;
      this.renderChips();
      try {
        const r = await api.chatAttach(f);
        this.attached.push({ path: r.path, name: r.name });
      } catch (e) {
        this.env.message(t("chat.attachError", { name: f.name, message: (e as Error).message }), "error");
      } finally {
        this.uploading--;
        this.renderChips();
      }
    }
    this.input.focus();
  }

  private renderChips(): void {
    this.chips.hidden = !this.attached.length && !this.uploading;
    const remove = (i: number) => () => {
      this.attached.splice(i, 1);
      this.renderChips();
    };
    this.chips.replaceChildren(
      ...this.attached.map((f, i) =>
        PICTURE.test(f.name) ? pictureEl(attachmentUrl(f.path, f.v), { label: f.name, time: f.markup?.time, pending: i, remove: remove(i) }) : h(
          "span",
          { class: "chat-file", title: f.path },
          inlineIcon(/\.(png|jpe?g|gif|webp)$/i.test(f.name) ? "image" : /\.(mp4|mov|webm|mkv)$/i.test(f.name) ? "video" : "transcript", 13),
          h("span", { class: "n" }, f.name),
          iconButton("close", t("chat.removeAttachment"), remove(i), { cls: "sm flat" }),
        ),
      ),
      this.uploading ? h("span", { class: "chat-file up" }, t("chat.sending")) : "",
    );
    this.send.disabled = this.uploading > 0;
  }

  // ------------------------------------------------------------ frame markup

  /** Set by the editor: what the chat bar's button does (the same as P: pause, then markFrame at the playhead). */
  markFrameHook?: () => void;

  /**
   * Marks the frame at `time` for the assistant: the window opens at once (the frame renders behind a
   * spinner); on confirm the clean frame and the marked one are uploaded, the marked one is the chip.
   */
  async markFrame(time: number): Promise<void> {
    if (this.marking) return;
    this.marking = true;
    let frame: Blob | null = null;
    let r: MarkupResult | null = null;
    try {
      r = await openMarkup({ base: async () => (frame = await api.frame(time)), time, name: "", confirm: "attach" });
    } catch (e) {
      this.env.message(t("markup.frameError", { message: (e as Error).message }), "error");
    }
    try {
      if (!r || !frame) return;
      const fps = this.env.fps?.() ?? 30;
      const orig = await api.chatAttach(frame, frameShotName(time, fps));
      const marked = await api.chatAttach(r.marked, frameShotName(time, fps, true));
      this.attached.push({ path: marked.path, name: marked.name, markup: { original: orig.path, marks: r.marks, time, size: r.size } });
      this.renderChips();
      this.reveal();
    } catch (e) {
      this.env.message(t("markup.saveError", { message: (e as Error).message }), "error");
    } finally {
      this.marking = false;
    }
  }

  private reveal(): void {
    if (this.env.reveal) this.env.reveal();
    else this.focus();
  }

  /** The pencil on a pending picture: its marks again (written over), or a picture from disk marked for the first time. */
  private async editPending(i: number): Promise<void> {
    const f = this.attached[i];
    if (!f || this.marking) return;
    this.marking = true;
    try {
      const r = await openMarkup({ base: attachmentUrl(f.markup?.original ?? f.path, f.markup ? undefined : f.v), time: f.markup?.time, marks: f.markup?.marks, name: f.name, confirm: f.markup ? "save" : "attach" });
      if (!r) return;
      const cur = this.attached.indexOf(f);
      if (cur < 0) return;
      if (f.markup) {
        await api.chatAttach(r.marked, f.name, f.path);
        this.attached[cur] = { ...f, markup: { ...f.markup, marks: r.marks, size: r.size }, v: (f.v ?? 0) + 1 };
      } else {
        // A picture attached from disk: it becomes the original, the marked copy takes its place.
        const up = await api.chatAttach(r.marked, markedPictureName(f.name));
        this.attached[cur] = { path: up.path, name: up.name, markup: { original: f.path, marks: r.marks, size: r.size } };
      }
      this.renderChips();
      this.reveal();
    } catch (e) {
      this.env.message(t("markup.saveError", { message: (e as Error).message }), "error");
    } finally {
      this.marking = false;
    }
  }

  /** The pencil on a picture already sent (or the assistant's): a copy is marked and becomes a new pending attachment. */
  private async editCopy(src: string, name: string, time?: number): Promise<void> {
    if (this.marking) return;
    this.marking = true;
    try {
      const blob = await (await fetch(src)).blob();
      const r = await openMarkup({ base: blob, time, name, confirm: "attach" });
      if (!r) return;
      const fps = this.env.fps?.() ?? 30;
      const ext = blob.type === "image/jpeg" ? ".jpg" : blob.type === "image/webp" ? ".webp" : blob.type === "image/gif" ? ".gif" : ".png";
      const baseName = typeof time === "number" ? frameShotName(time, fps) : /\.[a-z0-9]+$/i.test(name) ? name : `${name || "picture"}${ext}`;
      const orig = await api.chatAttach(blob, baseName);
      const marked = await api.chatAttach(r.marked, typeof time === "number" ? frameShotName(time, fps, true) : markedPictureName(baseName));
      this.attached.push({ path: marked.path, name: marked.name, markup: { original: orig.path, marks: r.marks, ...(typeof time === "number" ? { time } : {}), size: r.size } });
      this.renderChips();
      this.reveal();
    } catch (e) {
      this.env.message(t("markup.saveError", { message: (e as Error).message }), "error");
    } finally {
      this.marking = false;
    }
  }

  /** What the pencil does for one picture element of the panel. */
  private editOf(el: HTMLElement): () => void {
    const pending = el.dataset.pending;
    if (pending !== undefined) return () => void this.editPending(Number(pending));
    const src = el.dataset.src ?? "";
    const time = el.dataset.time !== undefined ? Number(el.dataset.time) : undefined;
    return () => void this.editCopy(src, el.dataset.label ?? "", time);
  }

  private pictureClick(e: MouseEvent): void {
    const el = (e.target as HTMLElement | null)?.closest?.("[data-act]") as HTMLElement | null;
    if (!el || !this.root.contains(el)) return;
    const act = el.dataset.act;
    if (act !== "img-edit" && act !== "img-view") return;
    e.preventDefault();
    e.stopPropagation();
    if (act === "img-edit") return this.editOf(el)();
    // Every picture of the conversation in order (sent, the assistant's, then the pending ones), from the clicked one.
    const imgs = [...this.list.querySelectorAll<HTMLImageElement>(".chat-img img"), ...this.chips.querySelectorAll<HTMLImageElement>(".chat-img img")];
    const items: ViewerImage[] = imgs.map((im) => ({ src: im.dataset.src ?? im.src, label: im.dataset.label, edit: this.editOf(im) }));
    const at = imgs.findIndex((im) => im.dataset.src === el.dataset.src && (im.dataset.pending ?? "") === (el.dataset.pending ?? ""));
    openImageViewer(items, Math.max(0, at));
  }

  focus(): void {
    if (this.root.classList.contains("collapsed")) this.setCollapsed(false);
    this.input.focus();
  }

  /** Puts a prompt in the box (not sent: the person completes it) and focuses it, the caret at the end. */
  prefill(text: string): void {
    this.focus();
    this.input.value = text;
    this.autosize();
    this.input.setSelectionRange(text.length, text.length);
  }

  async load(): Promise<void> {
    try {
      // The server follows the screen the panel is in (after a reload, or another project).
      this.setState(await api.chatScreen(this.screen));
    } catch (e) {
      this.env.message(t("chat.error", { message: (e as Error).message }), "error");
    }
    void api.agent().then((s) => this.onAgent(s), () => {});
  }

  /** Assistants changed (installed, signed in): refresh the picker only, the conversation stays as it is. */
  async onAgents(): Promise<void> {
    if (this.agentsTimer) return;
    this.agentsTimer = window.setTimeout(async () => {
      this.agentsTimer = 0;
      try {
        const s = await api.chat();
        if (this.state) {
          this.state.agents = s.agents;
          this.renderAgents();
        }
      } catch {
        /* next event */
      }
    }, 400);
  }
  private agentsTimer = 0;
  private lastClaude: AgentStatus | null = null;

  /** Sign-in state of Claude Code (from the server). */
  onAgent(s: AgentStatus): void {
    this.lastClaude = s;
    const out = s.agentAuth === "subscription" && !s.loggedIn && (this.state?.agent ?? "claude") === "claude";
    this.loginNote.hidden = !out;
    if (out)
      this.loginNote.replaceChildren(
        h("span", {}, s.error ? t("chat.claudeCodeError", { error: s.error }) : t("chat.claudeNotConnected")),
        h("button", { class: "btn sm primary", onclick: () => this.openSettings() }, t("chat.signIn")),
      );
  }

  /** A chat event from the server (WebSocket). */
  onEvent(ev: ChatEvent): void {
    if (ev.op === "state") return this.setState(ev.state);
    if (ev.seq !== undefined) {
      this.heard.push(ev);
      if (this.heard.length > HEARD_MAX) this.heard.splice(0, HEARD_MAX / 2);
    }
    if (this.state) this.apply(ev);
  }

  /**
   * The last events: a conversation asked for by HTTP can arrive after events sent later than it
   * was written, which are then applied over it (`setState`).
   */
  private heard: ChatEvent[] = [];

  private apply(ev: ChatEvent): void {
    if (!this.state || ev.op === "state") return;
    if (ev.seq !== undefined && this.state.seq !== undefined) {
      // Already in the conversation we have.
      if (ev.seq <= this.state.seq) return;
      // One is missing in between.
      if (ev.seq > this.state.seq + 1) return this.resync();
      this.state.seq = ev.seq;
    }
    if (ev.op === "busy") {
      this.state.busy = ev.busy;
      this.updateBusy();
    } else if (ev.op === "set") {
      // Past the end: the conversation we have is older than this event (its answer came after
      // events it did not hold yet): fetch it again rather than leave a gap in the list.
      if (ev.index > this.state.items.length) return this.resync();
      // (a copy: its text grows here, and the event may be applied again over another conversation)
      this.state.items[ev.index] = { ...ev.item };
      this.grown.delete(ev.index);
      this.renderItem(ev.index);
    } else if (ev.op === "append") {
      if (ev.index >= this.state.items.length) return this.resync();
      const it = this.state.items[ev.index] as { text?: string } | undefined;
      if (it && typeof it.text === "string") it.text += ev.text;
      this.grow(ev.index);
    }
  }

  /** Messages whose text grew since they were last drawn. */
  private grown = new Set<number>();
  private growTimer = 0;
  private growCost = 0;
  /**
   * An answer arrives a few letters at a time, dozens of times a second: drawing it each time took
   * the whole page's time (the timeline could not be scrolled while the assistant wrote). It is
   * drawn a few times a second instead, further apart when drawing it costs more.
   */
  private grow(index: number): void {
    this.grown.add(index);
    this.growTimer ||= window.setTimeout(() => {
      this.growTimer = 0;
      const t0 = performance.now();
      const all = [...this.grown];
      this.grown.clear();
      for (const i of all) this.renderItem(i);
      this.growCost = performance.now() - t0;
    }, Math.min(600, Math.max(60, this.growCost * 8)));
  }

  private resyncing = false;
  private resyncAgain = false;
  /** Fetches the whole conversation again (once at a time; again after it if another gap showed meanwhile). */
  private resync(): void {
    if (this.resyncing) {
      this.resyncAgain = true;
      return;
    }
    this.resyncing = true;
    api.chat().then(
      (s) => this.setState(s),
      () => {},
    ).finally(() => {
      this.resyncing = false;
      if (this.resyncAgain) {
        this.resyncAgain = false;
        this.resync();
      }
    });
  }

  private openSettings(): void {
    if (this.env.openSettings) this.env.openSettings("assistentes");
    else document.getElementById("settings")?.click();
  }

  private agentName(): string {
    return this.state?.agents.find((a) => a.id === this.state!.agent)?.name ?? "assistente";
  }

  /** The assistant picker: the ready ones (and the current one), then "Configurar…". */
  private renderAgents(): void {
    const s = this.state!;
    const shown = s.agents.filter((a) => a.ready || a.id === s.agent);
    this.agent.replaceChildren(
      ...shown.map((a) => h("option", { value: a.id, selected: a.id === s.agent }, a.ready ? a.name : t("chat.notConfigured", { name: a.name }))),
      h("option", { value: CONFIGURE }, t("chat.configureAssistants")),
    );
    this.agent.title = `${s.agents.find((a) => a.id === s.agent)?.vendor ?? ""}`;
    this.title.textContent = this.agentName();
    agentNameOf = (id) => s.agents.find((a) => a.id === id)?.name ?? id;
    // The top bar's chat button carries the assistant's name too.
    const top = document.querySelector("#chatToggle .chat-toggle-name");
    if (top) top.textContent = this.agentName();
    this.setPlaceholder();
  }

  private async switchAgent(id: string): Promise<void> {
    if (id === CONFIGURE) {
      this.agent.value = this.state?.agent ?? "claude";
      this.openSettings();
      return;
    }
    if (id === this.state?.agent) return;
    await this.configure({ agent: id as ChatState["agent"] });
    if (this.lastClaude) this.onAgent(this.lastClaude);
    if (id !== "claude") {
      // Start it now: its models show up before the first message.
      this.model.disabled = true;
      try {
        this.setState(await api.chatPrepare());
      } catch (e) {
        this.env.message(t("chat.error", { message: (e as Error).message }), "error");
      } finally {
        this.model.disabled = false;
      }
    }
  }

  /** Called when the conversation's state arrives (another conversation, new items). */
  onState?: () => void;

  /** The open conversation holds an auto edit request (its card's follow-ups belong to it). */
  get hasAutoEdit(): boolean {
    return !!this.state?.items.some((i) => i.kind === "user" && !!i.autoEdit);
  }

  /** Back to the conversation itself: the history list and the animation guide close. */
  showConversation(): void {
    this.closeGuide();
    if (!this.history.hidden) void this.toggleHistory(false);
  }

  /** The items as they are in the page (`els`), to tell which messages are the same after a whole new state. */
  private shown: ChatItem[] = [];

  /**
   * The whole conversation at once (it opened, a turn ended). A message that did not change keeps its
   * element: what the person opened stays open, and a long conversation is not laid out again.
   */
  private showItems(items: ChatItem[]): void {
    clearTimeout(this.growTimer);
    this.growTimer = 0;
    this.grown.clear();
    const old = this.els;
    const same = items.map((it, i) => !!old[i] && sameItem(this.shown[i], it));
    const kept = same.some(Boolean);
    if (!kept) this.openRuns.clear();
    const stick = !kept || this.atEnd();
    const top = this.list.scrollTop;
    this.els = items.map((it, i) => {
      if (same[i]) return old[i]!;
      const el = itemEl(it, this.timeLabel);
      if (old[i]?.tagName === "DETAILS" && el.tagName === "DETAILS" && kept) (el as HTMLDetailsElement).open = (old[i] as HTMLDetailsElement).open;
      return el;
    });
    this.shown = items.map((it) => ({ ...it }));
    if (!items.length) this.list.replaceChildren(this.empty());
    else if (!kept || this.els.length !== old.length || !same.every(Boolean)) this.list.replaceChildren(...this.els);
    this.groupRuns();
    this.list.scrollTop = stick ? this.list.scrollHeight : top;
  }

  private setState(s: ChatState): void {
    // Older than what is on screen: the events after it are already applied.
    if (this.state?.seq !== undefined && s.seq !== undefined && s.seq < this.state.seq) return;
    this.state = s;
    this.renderAgents();
    // The assistant's name is in the picker beside it: "Sonnet 5.5", not "Claude Sonnet 5.5" cut short by the narrow field.
    const vendor = `${this.agentName()} `;
    const short = (label: string) => (label.startsWith(vendor) && label.length > vendor.length ? label.slice(vendor.length) : label);
    this.model.replaceChildren(...s.models.map((m) => h("option", { value: m.id, selected: m.id === s.model, title: m.note }, short(m.label))));
    this.model.hidden = !s.models.length;
    this.effort.replaceChildren(...s.efforts.map((e) => h("option", { value: e.id, selected: e.id === s.effort }, e.label)));
    this.effort.hidden = !s.efforts.length;
    this.model.title = s.models.find((m) => m.id === s.model)?.note ?? "";
    this.showItems(s.items);
    this.updateBusy();
    const later = this.heard.filter((ev) => s.seq !== undefined && ev.seq! > s.seq);
    this.heard = later;
    for (const ev of later) this.apply(ev);
    this.onState?.();
  }

  private empty(): HTMLElement {
    if (this.screen === "text") return this.textEmpty();
    return h(
      "div",
      { class: "chat-empty" },
      h("p", { class: "chat-lead" }, t("chat.lead", { agentName: this.agentName() })),
      h(
        "ul",
        { class: "chat-can" },
        ...(
          [
            ["select", t("chat.canEdit"), t("chat.canUndo")],
            ["motion", t("chat.canMotion"), ""],
            ["download", t("chat.canDownload"), ""],
            ["eye", t("chat.canLook"), ""],
            ["render", t("chat.canRender"), ""],
            ["lock", t("chat.canAsk"), t("chat.canAskSub")],
          ] as const
        ).map(([ic, t, sub]) => h("li", {}, inlineIcon(ic, 14), h("span", {}, t, sub ? h("em", {}, ` · ${sub}`) : null))),
      ),
      h(
        "p",
        { class: "chat-cost" },
        inlineIcon("info", 13),
        h("span", {}, this.costText()),
      ),
      h("p", { class: "chat-lead" }, t("chat.tryThis")),
      // The first four examples that make sense for what the project has.
      ...chatExamples(this.env.examples?.() ?? null).map((id) => this.exampleButton(t(EXAMPLE_TEXT[id]), id)),
      sentNotice(),
    );
  }

  /** The empty conversation on the Text screen: what the assistant does with the text, and examples. */
  private textEmpty(): HTMLElement {
    return h(
      "div",
      { class: "chat-empty" },
      h("p", { class: "chat-lead" }, t("chat.textLead", { agentName: this.agentName() })),
      h(
        "ul",
        { class: "chat-can" },
        ...(
          [
            ["razor", t("chat.textCanCut"), t("chat.canUndo")],
            ["caption", t("chat.textCanFix"), t("chat.textCanFixSub")],
            ["motion", t("chat.textCanStyle"), ""],
          ] as const
        ).map(([ic, label, sub]) => h("li", {}, inlineIcon(ic, 14), h("span", {}, label, sub ? h("em", {}, ` · ${sub}`) : null))),
      ),
      h("p", { class: "chat-cost" }, inlineIcon("info", 13), h("span", {}, this.costText())),
      h("p", { class: "chat-lead" }, t("chat.tryThis")),
      ...[t("chat.textExample1"), t("chat.textExample2"), t("chat.textExample3"), t("chat.textExample4"), t("chat.textExample5")].map((ex) => this.exampleButton(ex)),
      sentNotice(),
    );
  }

  private costText(): string {
    return this.state?.agent === "opencode" ? t("chat.costOpencode") : t("chat.cost", { vendor: this.state?.agents.find((a) => a.id === this.state!.agent)?.vendor ?? "" });
  }

  /** An example prompt: a click puts it in the box, ready to send or adjust. */
  private exampleButton(text: string, id?: string): HTMLElement {
    return h("button", { class: "chat-example", ...(id ? { "data-example": id } : {}), onclick: () => ((this.input.value = text), this.autosize(), this.input.focus()) }, text);
  }

  private renderItem(i: number): void {
    const item = this.state!.items[i];
    if (!item) return;
    if (i === 0) this.list.querySelector(".chat-empty")?.remove();
    const old = this.els[i];
    const was = this.shown[i];
    this.shown[i] = { ...item };
    // A text that grew: only what is new in it goes in the page (a passage selected above stays selected).
    if (old && was?.kind === item.kind && (item.kind === "assistant" || item.kind === "thinking")) {
      const stick = this.atEnd();
      if (item.kind === "thinking") updateThinking(old, item);
      else patchChildren(old, itemEl(item, this.timeLabel));
      if (stick) this.list.scrollTop = this.list.scrollHeight;
      return;
    }
    const el = itemEl(item, this.timeLabel);
    // Keep a <details> open/closed as the user left it.
    if (old?.tagName === "DETAILS" && el.tagName === "DETAILS") (el as HTMLDetailsElement).open = (old as HTMLDetailsElement).open;
    const stick = this.atEnd();
    if (old) old.replaceWith(el);
    else this.list.append(el);
    this.els[i] = el;
    this.groupRuns();
    this.markLive();
    if (stick) this.list.scrollTop = this.list.scrollHeight;
  }

  /** The conversation is scrolled to its end: it follows what arrives. */
  private atEnd(): boolean {
    return this.list.scrollHeight - this.list.scrollTop - this.list.clientHeight < 40;
  }

  /** The step going on now (the last one, while the assistant works): it says itself that it is at work. */
  private live: HTMLElement | null = null;
  private markLive(): void {
    const items = this.state?.items ?? [];
    const last = items[items.length - 1];
    const el = this.state?.busy && (last?.kind === "thinking" || (last?.kind === "tool" && last.status === "running")) ? (this.els[items.length - 1] ?? null) : null;
    this.root.classList.toggle("step-live", !!el);
    if (el === this.live) return;
    const before = this.live;
    this.live = el;
    before?.classList.remove("live");
    el?.classList.add("live");
    for (const x of [before, el]) if (x) updateThinking(x);
  }

  /**
   * Tool steps in a row (with the reasoning between them) fold into their last one;
   * a "+N steps" line above opens the whole run, in order.
   */
  private groupRuns(): void {
    const items = this.state?.items ?? [];
    for (const b of this.list.querySelectorAll(":scope > .tool-run-toggle")) b.remove();
    let i = 0;
    while (i < items.length) {
      if (!isStep(items[i])) {
        this.els[i]?.classList.remove("run-hidden");
        i++;
        continue;
      }
      let end = i;
      while (end + 1 < items.length && isStep(items[end + 1])) end++;
      const tools = items.slice(i, end + 1).filter((x) => x.kind === "tool").length;
      const start = i;
      const fold = tools >= 2;
      const open = this.openRuns.has(start);
      for (let k = start; k <= end; k++) this.els[k]?.classList.toggle("run-hidden", fold && !open && k !== end);
      if (fold && this.els[start]) {
        const hidden = end - start;
        const b = h(
          "button",
          {
            type: "button",
            class: `tool-run-toggle${open ? " open" : ""}`,
            "aria-expanded": String(open),
            onclick: () => {
              if (open) this.openRuns.delete(start);
              else this.openRuns.add(start);
              this.groupRuns();
            },
          },
          inlineIcon(open ? "down" : "right", 12),
          h("span", {}, open ? t("chat.stepsHide") : tn("chat.steps", hidden)),
        );
        this.els[start]!.before(b);
      }
      i = end + 1;
    }
  }

  private updateBusy(): void {
    const busy = !!this.state?.busy;
    this.root.classList.toggle("busy", busy);
    this.markLive();
    if (busy) this.list.dataset.working = t("chat.working", { agentName: this.agentName() });
    this.onBusy?.(busy);
    setIcon(this.send, busy ? "stop" : "send");
    this.send.dataset.tip = busy ? t("chat.stopAgent", { agentName: this.agentName() }) : t("chat.send");
    this.send.setAttribute("aria-label", busy ? t("chat.stop") : t("chat.send"));
  }

  /** Messages already sent, newest last (↑ / ↓ in the box walk through them, like a terminal). */
  private sentTexts(): string[] {
    return (this.state?.items ?? []).flatMap((it) => (it.kind === "user" && it.text.trim() ? [it.text] : []));
  }
  private histPos = -1;
  private histDraft = "";
  private historyKey(e: KeyboardEvent): void {
    const el = this.input;
    const up = e.key === "ArrowUp";
    // Only from the first line (↑) or the last line (↓): elsewhere the arrows move the caret.
    if (up && el.value.slice(0, el.selectionStart).includes("\n")) return;
    if (!up && el.value.slice(el.selectionEnd).includes("\n")) return;
    const sent = this.sentTexts();
    if (!sent.length || (!up && this.histPos < 0)) return;
    if (this.histPos < 0) {
      this.histDraft = el.value;
      this.histPos = sent.length;
    }
    const next = this.histPos + (up ? -1 : 1);
    if (next < 0) return;
    e.preventDefault();
    this.histPos = next;
    el.value = next >= sent.length ? this.histDraft : sent[next]!;
    if (next >= sent.length) this.histPos = -1;
    this.autosize();
    el.setSelectionRange(el.value.length, el.value.length);
  }

  private async submit(): Promise<void> {
    this.histPos = -1;
    const text = this.input.value.trim();
    const guide = this.guide.picks;
    const take = this.dockOpts.intercept?.() ?? null;
    if (take && !this.attached.length && guideIsEmpty(guide)) return this.submitTaken(text, take);
    if ((!text && !this.attached.length && guideIsEmpty(guide)) || this.state?.busy || this.uploading) return;
    const files = this.attached.map((f) => f.path);
    const frameMarks = this.attached.flatMap((f) => (f.markup ? [{ file: f.path, original: f.markup.original, ...(typeof f.markup.time === "number" ? { time: f.markup.time } : {}), size: f.markup.size, marks: f.markup.marks }] : []));
    const pending = this.attached;
    this.input.value = "";
    this.autosize();
    this.attached = [];
    this.renderChips();
    // The marked options go with this message only.
    this.guide.picks = {};
    this.setGuideOpen(false);
    try {
      await api.chatSend(text || (files.length ? t("chat.seeAttached") : t("animGuide.onlyPicks")), { ...this.context(), ...(guideIsEmpty(guide) ? {} : { guide }), ...(frameMarks.length ? { frameMarks } : {}) }, files);
    } catch (e) {
      this.input.value = text;
      this.attached = pending;
      this.renderChips();
      this.guide.picks = guide;
      this.env.message(t("chat.error", { message: (e as Error).message }), "error");
    }
  }

  /**
   * A message the docking screen takes (`DockOptions.intercept`): shown at once, kept in the box
   * until it is done (the screen writes it in the conversation), said when it fails.
   */
  private async submitTaken(text: string, take: (text: string) => Promise<void>): Promise<void> {
    if (!text || this.intercepting || this.state?.busy) return;
    this.intercepting = true;
    const shown = h("div", { class: "msg user pending" }, text);
    this.list.append(shown);
    this.list.scrollTop = this.list.scrollHeight;
    this.root.classList.add("busy", "taking");
    this.list.dataset.working = t("journey.ask.working");
    this.input.readOnly = true;
    try {
      await take(text);
      if (this.input.value.trim() === text) this.input.value = "";
      this.autosize();
    } catch (e) {
      this.env.message(t("journey.ask.failed", { error: (e as Error).message || "?" }), "error");
    } finally {
      shown.remove();
      this.intercepting = false;
      this.input.readOnly = false;
      this.root.classList.remove("taking");
      this.updateBusy();
    }
  }

  /** The assistant is working on a turn. */
  get busy(): boolean {
    return !!this.state?.busy;
  }

  /** A message can go now: the conversation is loaded, no turn runs and the assistant is not waiting for a sign-in. */
  get ready(): boolean {
    return !!this.state && !this.state.busy && this.loginNote.hidden;
  }

  /**
   * Sends a message written elsewhere (the auto edit card: its request with the options, a refinement;
   * the "Who speaks" check of the pieces not sure); false when it could not be sent.
   */
  async sendMessage(text: string, o: { autoEdit?: AutoEditOptions; speakerCheck?: { clips: string[] }; shown?: string[]; refine?: string } = {}): Promise<boolean> {
    if (this.state?.busy) return false;
    if (!this.history.hidden) await this.toggleHistory(false);
    try {
      await api.chatSend(text, this.context(), [], o.autoEdit, o.speakerCheck, { shown: o.shown, refine: o.refine });
      return true;
    } catch (e) {
      this.env.message(t("chat.error", { message: (e as Error).message }), "error");
      return false;
    }
  }

  /**
   * An Edit with AI build or a follow-up in its conversation (docs/AI-JOURNEY.md 17.1, 18):
   * throws the server's refusal (409 busy or stale, 400) so the journey can say why.
   */
  async sendJourney(text: string, o: { journey?: JourneyBuild; refine?: string }): Promise<{ run?: string }> {
    if (this.state?.busy) throw Object.assign(new Error(t("journey.build.busy")), { status: 409, code: "busy" });
    if (!this.history.hidden) await this.toggleHistory(false);
    const r = await api.chatSend(text, this.context(), [], undefined, undefined, { ...(o.journey ? { journey: o.journey } : {}), ...(o.refine ? { refine: o.refine } : {}) });
    return r.run ? { run: r.run.id } : {};
  }

  private async configure(o: { model?: string; effort?: string; agent?: ChatState["agent"] }): Promise<void> {
    try {
      this.setState(await api.chatConfig(o));
    } catch (e) {
      this.env.message(t("chat.error", { message: (e as Error).message }), "error");
    }
  }

  /** A new conversation; the current one stays in the history. */
  private async reset(): Promise<void> {
    if (!this.history.hidden) await this.toggleHistory(false);
    await api.chatReset();
  }
}

/**
 * The assistant's questions (AskUserQuestion) as a card: the options as chips (one or
 * several, as the question allows) plus a free answer; the turn waits for it. Once
 * answered, the card keeps the choice.
 */
function questionEl(item: Extract<ChatItem, { kind: "question" }>): HTMLElement {
  if (item.status !== "pending") {
    return h(
      "div",
      { class: `msg question ${item.status}` },
      ...item.questions.map((q) =>
        h("div", { class: "q-done" }, h("span", { class: "q-text" }, q.question), h("b", {}, item.status === "skipped" ? t("chat.qSkipped") : (item.answers?.[q.question] ?? ""))),
      ),
    );
  }
  const picked = item.questions.map(() => new Set<string>());
  const others = item.questions.map(() => h("input", { type: "text", class: "q-other", placeholder: t("chat.qOther") }) as HTMLInputElement);
  const send = h("button", { class: "btn sm primary", "data-act": "answer", disabled: true }, t("chat.qAnswer")) as HTMLButtonElement;
  const answerOf = (i: number): string => [...picked[i]!, others[i]!.value.trim()].filter(Boolean).join(", ");
  const sync = () => (send.disabled = item.questions.some((_, i) => !answerOf(i)));
  const blocks = item.questions.map((q, i) => {
    const chips = q.options.map((o) => {
      const b = h("button", { class: "q-opt", "data-tip": o.description ?? "", type: "button" }, o.label);
      b.onclick = () => {
        const set = picked[i]!;
        if (!q.multiSelect) {
          for (const x of chips) x.classList.remove("on");
          const had = set.has(o.label);
          set.clear();
          if (!had) set.add(o.label);
        } else if (set.has(o.label)) set.delete(o.label);
        else set.add(o.label);
        b.classList.toggle("on", set.has(o.label));
        sync();
      };
      return b;
    });
    others[i]!.addEventListener("input", sync);
    others[i]!.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !send.disabled) send.click();
    });
    return h(
      "div",
      { class: "q-block" },
      q.header ? h("span", { class: "q-head" }, q.header) : null,
      h("div", { class: "q-text" }, q.question),
      h("div", { class: "q-opts" }, ...chips),
      others[i]!,
    );
  });
  send.onclick = () => void api.chatQuestion(item.id, Object.fromEntries(item.questions.map((q, i) => [q.question, answerOf(i)])));
  const skip = h("button", { class: "btn sm flat", "data-act": "skip", "data-tip": t("chat.qSkipTip"), onclick: () => void api.chatQuestion(item.id, null) }, t("chat.qSkip"));
  return h("div", { class: "msg question pending" }, ...blocks, h("div", { class: "perm-actions" }, send, skip));
}

/** Puts a text back in the message box (set by the panel). */
let reuseHook: ((text: string) => void) | null = null;

let askHook: ((text: string) => void) | null = null;
/** main.ts: how `askAssistant` reaches the chat panel (open it where it is, prefill, focus). */
export function setAskAssistant(fn: (text: string) => void): void {
  askHook = fn;
}
/** Opens the assistant with a prompt to complete (e.g. "Adjust the subtitle animation …: "). */
export function askAssistant(text: string): void {
  askHook?.(text);
}

/** Small actions on a message, shown on hover: copy it, and for the person's own, write it again. */
function msgActions(text: string, mine: boolean): HTMLElement {
  const copy = iconButton("copy", t("chat.copyMsg"), () => {
    void navigator.clipboard.writeText(text).then(() => {
      setIcon(copy, "check");
      setTimeout(() => setIcon(copy, "copy"), 1200);
    });
  }, { cls: "flat", data: { act: "copy" } });
  return h(
    "span",
    { class: "msg-acts" },
    copy,
    mine ? iconButton("redo", t("chat.reuseMsg"), () => reuseHook?.(text), { cls: "flat", data: { act: "reuse" } }) : null,
  );
}

/** Assistant names by id (set by the panel), for the summary items. */
let agentNameOf = (id: string): string => id;

/** How an error item opens Settings (set by the panel). */
let openSettingsHook: (() => void) | null = null;

/** How a memory tag opens Settings on the memories, and how a card's button reports a failure (set by the panel). */
let openMemoriesHook: (() => void) | null = null;
let memoryErrorHook: ((message: string) => void) | null = null;

/** The text of each start screen example (the ids and their conditions: src/core/chat-examples.ts). */
const EXAMPLE_TEXT = {
  autoEdit: "chat.ex.autoEdit",
  cutText: "chat.ex.cutText",
  vertical: "chat.ex.vertical",
  broll: "chat.ex.broll",
  findShot: "chat.ex.findShot",
  music: "chat.ex.music",
  lowerThird: "chat.example1",
  captionLook: "chat.example2",
  narration: "chat.ex.narration",
  check: "chat.example4",
  whatsHere: "chat.ex.whatsHere",
} as const;

/**
 * A memory the assistant saved, changed, removed or said it is following: one compact line.
 * Saved and updated ones carry two icon buttons, undo and move to the other memory.
 */
function memoryEl(item: Extract<ChatItem, { kind: "memory" }>): HTMLElement {
  if (item.action === "applied") return h("div", { class: "msg memory applied", "data-memory-action": "applied" }, memoryTags(item.items, () => openMemoriesHook?.(), { label: true }));
  const gone = item.action === "removed" || !!item.undone;
  const act = (fn: () => Promise<unknown>) => () => void fn().catch((e: unknown) => memoryErrorHook?.((e as Error).message));
  const tip = t(item.action === "saved" ? "memory.saved" : item.action === "updated" ? "memory.updated" : "memory.removed");
  return h(
    "div",
    { class: `msg memory${gone ? " gone" : ""}`, "data-memory": item.id, "data-memory-action": item.action, ...(item.undone ? { "data-undone": "" } : {}) },
    h("span", { class: "mem-ico", "data-tip": tip, role: "img", "aria-label": tip }, inlineIcon("bookmark", 13)),
    scopeMark(item.scope),
    h("span", { class: "mem-text", "data-tip": item.text }, item.text),
    gone
      ? null
      : h(
          "span",
          { class: "mem-actions" },
          iconButton("undo", t("memory.undo"), act(() => api.memoryUndo(item.id)), { cls: "sm flat", data: { act: "memory-undo" } }),
          iconButton(item.scope === "project" ? "globe" : "folder", t(item.scope === "project" ? "memory.moveToGlobal" : "memory.moveToProject"), act(() => api.memoryMove(item.id)), { cls: "sm flat", data: { act: "memory-move" } }),
        ),
  );
}

/** The tag of a message that built an Edit with AI plan: the script's title. */
function journeyMark(j: { plan: string; title: string }): HTMLElement {
  return h("div", { class: "ae-sent", "data-journey": j.plan }, h("span", { class: "ae-sent-title" }, inlineIcon("sparkle", 12), t("journey.title")), j.title ? h("span", { class: "ae-tag" }, j.title) : null);
}

/** The marked range a message went with; a side that was not marked is left empty. */
function rangeTagEl(r: { in?: number; out?: number }, label: (t: number) => string): HTMLElement {
  const side = (x: number | undefined) => (x === undefined ? "" : label(x));
  return h("div", { class: "msg-tags" }, h("span", { class: "range-tag" }, inlineIcon("markIn", 10), `${side(r.in)} → ${side(r.out)}`.trim(), inlineIcon("markOut", 10)));
}

function itemEl(item: ChatItem, timeLabel: (t: number) => string): HTMLElement {
  switch (item.kind) {
    case "user":
      return h(
        "div",
        { class: "msg user" },
        item.autoEdit ? autoEditMark(item.autoEdit) : null,
        item.journey ? journeyMark(item.journey) : null,
        // An auto edit sent with the options alone carries only its name as text: the mark says it already.
        item.speakerCheck ? h("div", { class: "ae-sent" }, h("span", { class: "ae-sent-title", "data-speaker-check": "" }, inlineIcon("target", 12), t("reframe.checkTag", { n: item.speakerCheck.clips.length }))) : null,
        (item.autoEdit && item.text === t("autoEdit.title")) || (item.journey && item.text === t("journey.title")) ? null : item.text,
        item.files?.length
          ? h(
              "div",
              { class: "msg-files" },
              ...item.files.map((f) => {
                const name = f.split("/").pop()!;
                if (!PICTURE.test(f)) return h("span", { class: "chat-file" }, inlineIcon("attach", 12), name);
                const time = item.frameMarks?.find((m) => m.file === f)?.time;
                const el = pictureEl(attachmentUrl(f), { label: name, time });
                if (typeof time === "number") for (const x of el.querySelectorAll<HTMLElement>("[data-src]")) x.dataset.time = String(time);
                return el;
              }),
            )
          : null,
        item.guide && !guideIsEmpty(item.guide) ? guideTagsEl(item.guide) : null,
        item.range && (item.range.in !== undefined || item.range.out !== undefined) ? rangeTagEl(item.range, timeLabel) : null,
        msgActions(item.text, true),
      );
    case "assistant": {
      const d = h("div", { class: "msg assistant" });
      d.innerHTML = markdown(item.text);
      for (const a of d.querySelectorAll<HTMLElement>("a.time-link")) a.dataset.tip = t("chat.timeLinkTip");
      d.append(msgActions(item.text, false));
      return d;
    }
    case "thinking":
      return thinkingEl(item);
    case "tool":
      return toolEl(item, item.image ? pictureEl(item.image, { label: item.summary }) : null);
    case "audio":
      return h("div", { class: "msg audio" }, h("span", { class: "audio-label" }, inlineIcon("volume", 13), h("span", {}, item.label)), h("audio", { controls: true, preload: "none", src: item.src, "aria-label": t("chat.audio") }));
    case "permission":
      return h(
        "div",
        { class: `msg permission ${item.status}` },
        h("div", { class: "perm-q" }, item.status === "pending" ? t("chat.permWants") : item.status === "allowed" ? t("chat.permAllowed") : t("chat.permDenied")),
        h("pre", {}, item.summary),
        item.status === "pending"
          ? h(
              "div",
              { class: "perm-actions" },
              h("button", { class: "btn sm primary", onclick: () => void api.chatPermission(item.id, true) }, t("chat.allow")),
              h("button", { class: "btn sm", onclick: () => void api.chatPermission(item.id, false) }, t("chat.deny")),
            )
          : null,
      );
    case "question":
      return questionEl(item);
    case "memory":
      return memoryEl(item);
    case "summary":
      return h(
        "details",
        { class: "msg summary" },
        h("summary", {}, item.project ? t("chat.summaryFromProject", { agent: agentNameOf(item.from), project: item.project }) : t("chat.summaryFrom", { agent: agentNameOf(item.from) })),
        item.goal ? h("p", {}, h("b", {}, t("chat.summaryGoal")), " ", item.goal) : null,
        item.done.length ? h("div", {}, h("b", {}, t("chat.summaryDone")), h("ul", {}, ...item.done.map((d) => h("li", {}, d)))) : null,
        ...item.recent.map((r) => h("p", { class: `sum-${r.who}` }, h("b", {}, r.who === "user" ? t("chat.summaryYou") : t("chat.summaryAssistant")), " ", r.text)),
        h("p", { class: "sum-note" }, t("chat.summaryNote")),
      );
    case "error": {
      const { head, detail } = splitError(item.text);
      return h(
        "div",
        { class: "msg error", role: "alert" },
        inlineIcon("warning", 15),
        h(
          "div",
          { class: "err-body" },
          h("div", {}, head),
          detail ? h("details", {}, h("summary", {}, t("chat.errorDetail")), h("pre", {}, detail)) : null,
          /⚙|Settings|Configurações|Configuración|设置/.test(item.text) ? h("button", { class: "btn sm primary", onclick: () => openSettingsHook?.() }, t("chat.openSettings")) : null,
        ),
      );
    }
  }
}

/**
 * The start screen's quiet line: what is sent to the assistant goes to the AI
 * provider the person chose, with the terms a click away (opened like About does).
 */
function sentNotice(): HTMLElement {
  return h("p", { class: "chat-sent-note" }, t("chat.sentNotice"), " ", h("a", { href: "/api/about/terms", target: "_blank", rel: "noreferrer" }, t("chat.sentTerms")));
}

/** Two states of a message with the same content. */
function sameItem(a: ChatItem | undefined, b: ChatItem): boolean {
  if (!a || a.kind !== b.kind) return false;
  const x = a as unknown as Record<string, unknown>;
  const y = b as unknown as Record<string, unknown>;
  return [...new Set([...Object.keys(x), ...Object.keys(y)])].every((k) => x[k] === y[k] || (typeof x[k] === "object" && JSON.stringify(x[k]) === JSON.stringify(y[k])));
}

/** Makes `el` hold what `next` holds, keeping the children they have in common at the start. */
function patchChildren(el: HTMLElement, next: HTMLElement): void {
  const a = [...el.childNodes];
  const b = [...next.childNodes];
  let i = 0;
  while (i < a.length && i < b.length - 1 && a[i]!.isEqualNode(b[i]!)) i++;
  for (const n of a.slice(i)) n.remove();
  el.append(...b.slice(i));
}

/** A step of the assistant's work (a tool call or its reasoning): runs of them fold. */
function isStep(item: ChatItem | undefined): boolean {
  return item?.kind === "tool" || item?.kind === "thinking";
}
