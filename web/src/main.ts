/** UI shell: wires the store, the preview engine, the panels and the server together. */
import { perf } from "./perf.js";
import { applyIcons, icon, inlineIcon, setIcon } from "./ui/icons.js";
import { FormatMenu } from "./ui/format-menu.js";
import { h } from "./ui/dom.js";
import { PROJECT_TOO_NEW, updateButton } from "./ui/update-required.js";
import { installTooltips } from "./ui/tooltip.js";
import { api, connectEvents } from "./api.js";
import { PreviewEngine } from "./engine/engine.js";
import { watchUserActivity } from "./activity.js";
import { loadProjectFonts } from "./fonts.js";
import { early } from "./boot-early.js";
import { setCaptionDefaults } from "./caption-defaults.js";
import { EditorStore } from "./state/store.js";
import { PreviewHandles } from "./ui/handles.js";
import { Inspector } from "./ui/inspector.js";
import { Library } from "./ui/library.js";
import { ChatPanel, setAskAssistant, type AssistantDock } from "./ui/chat.js";
import { MusicPanel } from "./ui/music.js";
import { TextScreen } from "./ui/text-screen.js";
import { CaptionBar } from "./ui/caption-bar.js";
import { RecursosPanel, useRecurso, type RecursosEnv } from "./ui/recursos.js";
import type { RecursoCategory } from "../../src/server/types.js";
import { isHelpKey, toggleShortcutsHelp } from "./ui/shortcuts.js";
import { openSettings, settingsMemoryChanged } from "./ui/settings.js";
import { agentsChanged, agentsClaudeStatus } from "./ui/agents-panel.js";
import { openAbout } from "./ui/about.js";
import { ExportDialog } from "./ui/export.js";
import { RenderDialog } from "./ui/render.js";
import { notifyDrive, openDriveImport } from "./ui/drive.js";
import { desktop } from "./desktop.js";
import { fmtTime, TimelineView } from "./ui/timeline.js";
import { SequenceEditor } from "./ui/sequence.js";
import { addClip, addTrack, applyDissolve, changeFormat, keyframeTimes, lengthOf, toggleKeyframe, type Side } from "../../src/core/edit.js";
import { KEYFRAME_PROPS as ANIMATABLE, type Aspect } from "../../src/schema/project.js";
import type { JobSummary, SettingsView } from "../../src/server/types.js";
import { t } from "../../src/i18n/index.js";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
applyIcons();
installTooltips();

const store = new EditorStore();
store.onConflict = () =>
  showMessage(t("main.fileChangedOutside"), "warn");
const engine = new PreviewEngine($<HTMLCanvasElement>("preview"), $("overlay"), $("media"));
watchUserActivity();

const seek = (t: number) => {
  stopShuttle();
  engine.pause();
  engine.seek(t);
};
/** In/out marks (I / O), saved in project.editor: renders use only this part when set. */
const marks = (): { in?: number; out?: number } => ({ in: store.view.in, out: store.view.out });
const timeline = new TimelineView($("timeline"), store, {
  time: () => engine.time,
  seek,
  editSubtitle: (i) => inspector.focusSubtitleText(i),
  timeline: () => engine.timeline,
  marks,
  dropRecurso: (path, category, trackId, start) => void useRecurso(store, recursosEnv, path, category as RecursoCategory, { trackId, start }),
  editTranscript: (clipId, time) => openText({ clipId, time }),
  openSequence: (clipId) => void openSequence(clipId),
  message: (text) => showMessage(text, "info"),
});
const handles = new PreviewHandles($("overlay"), engine, store);
function applySettings(v: SettingsView): void {
  // The caption font and "my default" look ("Default style" and new projects use them).
  setCaptionDefaults(v);
  engine.waitForVideo = v.animationPreview === "wait";
}
void api.settings().then(applySettings, () => undefined);
const inspector = new Inspector($("inspector"), store, {
  message: (text) => showMessage(text, "info"),
  time: () => engine.time,
  seek,
  pickColor: (cb) => handles.pickColor(cb),
  setAspect: (aspect, size) => store.apply(changeFormat(store.project, aspect, size)),
  addDissolve: (clipId: string, side: Side) => {
    const r = applyDissolve(store.project, store.media, clipId, side);
    if (store.apply(r.project)) store.select({ kind: "transition", clipId: r.clipId, side: r.side });
  },
  dragDissolve: (e) => timeline.beginDissolveDrag(e),
  cropOnPreview: (clipId) => handles.startCrop(clipId),
  timelineNow: () => engine.timeline,
});
// Sequence editor: an animation clip opened in the timeline area (double click).
const sequence = new SequenceEditor(store, { timeline: $("timeline"), stage: $("stage"), inspector: $("inspector") }, {
  message: (text, kind) => showMessage(text, kind ?? "error"),
  changed: (open) => {
    setIcon($("play"), "play");
    // The sequence plays the composition's sounds itself: the main preview's stay quiet meanwhile.
    engine.suspendSounds(open);
    if (!open) {
      $("time").textContent = fmtTime(engine.time, engine.fps);
      $("duration").textContent = fmtTime(engine.duration, engine.fps);
      timeline.render();
      inspector.render(true);
    }
  },
  showTime: (t, duration, fps) => {
    $("time").textContent = fmtTime(t, fps);
    $("duration").textContent = fmtTime(duration, fps);
  },
  playState: (playing) => setIcon($("play"), playing ? "pause" : "play"),
});
async function openSequence(clipId: string): Promise<void> {
  stop();
  await store.flush().catch(() => {});
  await sequence.open(clipId);
}

const library = new Library($("library"), store, { time: () => engine.time, message: showMessage, transcribe: (id) => transcribeAsset(id) });
/** Refreshes the library's "📝" badges. */
function loadTranscripts(): void {
  api.transcripts().then(
    (list) => {
      library.setTranscribed(list.map((t) => t.assetId));
      text.setTranscripts(list);
    },
    () => {}, // older server without transcripts
  );
}
const recursosEnv: RecursosEnv = { time: () => engine.time, duration: () => engine.duration, message: showMessage };
const recursos = new RecursosPanel($("recursos"), store, recursosEnv);
const music = new MusicPanel($("musicas"), store, recursosEnv);
// The Text screen (tab "script"): the transcript as the edit, the preview with the caption
// look over it, the timeline below and the assistant docked on the right.
const text = new TextScreen($("script"), store, {
  time: () => engine.time,
  playing: () => engine.playing,
  seek: (t) => seek(t),
  message: showMessage,
  openSettings: (closed) => void openSettings(showMessage, undefined, { section: "transcricao", onClose: closed }),
  assistantHost: $("textoAssistant"),
  // The same chat panel docks here (ChatPanel.dock through the AssistantDock below).
  assistant: { enter: (host) => assistant.enter(host), leave: () => assistant.leave() },
});
const captionBar = new CaptionBar($("captionBar"), store, (m) => showMessage(m, "info"));
/** The tab open before the Text screen (T goes back to it). */
let tabBeforeText = "library";

/** Opens the Text screen, at a clip's words or at the word said at a timeline time. */
function openText(at?: { clipId?: string; time?: number }): void {
  if (!textWin.open) showTab("script");
  if (at) text.goTo(at);
}

/**
 * "Transcribe" from the library: the file goes on the timeline if it is not
 * there yet (at the end), the Text screen opens at it and the transcription
 * starts in place (or its words show, when it has a transcript).
 */
function transcribeAsset(assetId: string): void {
  let p = store.project;
  let clip = p.clips.find((c) => c.asset === assetId);
  if (!clip) {
    const end = Math.max(0, ...p.clips.map((c) => c.start + lengthOf(c, store.media, p.assets)));
    const video = p.tracks.find((tr) => p.clips.some((c) => c.track === tr.id && store.media[c.asset]?.kind === "video"));
    let trackId = video?.id;
    if (!trackId) {
      const r = addTrack(p);
      p = r.project;
      trackId = r.trackId;
    }
    const r = addClip(p, store.media, { assetId, trackId, start: end });
    if (!store.apply(r.project)) return;
    clip = store.project.clips.find((c) => c.id === r.clipId);
  }
  openText({ clipId: clip?.id });
  if (!library.isTranscribed(assetId)) void text.transcribe([assetId]);
}

// Left panel tabs: Media | Resources | Music | Text.
/**
 * The Text window floats over the editor (like the old transcription window): the
 * document, the preview with its caption bar and transport, and the assistant are
 * moved into it while it is open, and back to their places when it closes. The
 * timeline stays underneath and takes every cut at once.
 */
const textWin = {
  el: $("textoWin"),
  /** Where each moved part lives in the editor: parent and the node after it. */
  homes: [] as { node: HTMLElement; parent: Node; next: Node | null }[],
  get open(): boolean {
    return !this.el.hidden;
  },
  move(node: HTMLElement, into: HTMLElement): void {
    this.homes.push({ node, parent: node.parentNode!, next: node.nextSibling });
    into.append(node);
  },
  /**
   * Only writes to the DOM (moves and classes), no measuring: together with
   * what the screens do right after (showTab), opening or closing is one
   * layout. The preview is fitted to its new place by the stage's
   * ResizeObserver, in that same layout pass.
   */
  show(on: boolean): void {
    if (on === this.open) return;
    if (on) {
      this.move($("script"), $("textoWinDoc"));
      this.move($("captionBar"), $("textoWinStage"));
      this.move($("stage"), $("textoWinStage"));
      this.move(document.querySelector<HTMLElement>(".center > .transport")!, $("textoWinStage"));
      this.move($("textoAssistant"), $("textoWinAssist"));
      $("script").hidden = false;
      this.el.hidden = false;
    } else {
      this.el.hidden = true;
      for (const h of this.homes.reverse()) h.parent.insertBefore(h.node, h.next);
      this.homes = [];
      $("script").hidden = true;
    }
    document.body.classList.toggle("texto", on);
  },
};
/** The Text window is over the editor: what it covers is not drawn (see "store → views"). */
let covered = false;
$("textoWinClose").onclick = () => showTab(tabBeforeText);
// A click on the dimmed editor around the window closes it too.
textWin.el.addEventListener("mousedown", (e) => {
  if (e.target === textWin.el) showTab(tabBeforeText);
});

function showTab(tab: string): void {
  const isText = tab === "script";
  if (!isText) {
    tabBeforeText = tab;
    for (const b of $("leftTabs").querySelectorAll<HTMLButtonElement>("button")) b.classList.toggle("on", b.dataset.tab === tab);
    for (const id of ["library", "recursos", "musicas"]) $(id).hidden = id !== tab;
  }
  const wasText = textWin.open;
  textWin.show(isText);
  // The caption bar before the document: the document measures itself when it shows, after every other change is in.
  captionBar.show(isText);
  text.show(isText);
  if (wasText !== isText) editorCovered(isText);
  if (store.project) store.setView({ panel: tab === "library" ? undefined : (tab as "recursos" | "musicas" | "script") });
  if (tab === "recursos") void recursos.load();
  if (tab === "musicas") music.show();
}
for (const b of $("leftTabs").querySelectorAll<HTMLButtonElement>("button")) b.onclick = () => showTab(b.dataset.tab!);
const chat = new ChatPanel($("chat"), {
  context: () => ({ time: engine.time, selection: store.selection, marks: marks(), activeTrack: timeline.currentTrack, sequence: sequence.chatContext }),
  message: showMessage,
  openSettings: (section) => void openSettings(showMessage, (v) => (applySettings(v), void chat.load()), { section }),
});

/**
 * The assistant inside another screen (the Text screen): the same panel, moved
 * there on enter and back to its column on leave. Screens get it as `env.assistant`.
 */
const assistant: AssistantDock = {
  enter: (host) => void chat.dock(host, { context: "text" }),
  leave: () => void chat.dock(null),
};

// The chat column: open by default on wide screens; the choice is remembered.
function setChatOpen(open: boolean): void {
  document.body.classList.toggle("chat-open", open);
  localStorage.setItem("chrisCut.chatOpen", open ? "1" : "0");
  if (store.project) store.setView({ chatOpen: open });
}
{
  const saved = localStorage.getItem("chrisCut.chatOpen");
  document.body.classList.toggle("chat-open", saved ? saved === "1" : window.innerWidth >= 1500);
}
$("chatToggle").onclick = () => setChatOpen(!document.body.classList.contains("chat-open"));

// Side panels (left: Media/Resources/Music; right: inspector) collapse to a thin strip
// at the window edge. A screen layout choice, remembered in this browser (not in the project).
function setPanelCollapsed(side: "left" | "right", collapsed: boolean): void {
  document.body.classList.toggle(`${side}-collapsed`, collapsed);
  localStorage.setItem(`chrisCut.${side}Collapsed`, collapsed ? "1" : "0");
  const b = $(`${side}Collapse`);
  const open = side === "left" ? "nextFrame" : "prevFrame";
  const close = side === "left" ? "prevFrame" : "nextFrame";
  setIcon(b, collapsed ? open : close);
  b.dataset.tip = collapsed ? t("main.showPanel") : t("main.collapsePanel");
  b.setAttribute("aria-label", b.dataset.tip);
  b.setAttribute("aria-expanded", String(!collapsed));
  if (side === "right") inspectorShown();
}
for (const side of ["left", "right"] as const) {
  setPanelCollapsed(side, localStorage.getItem(`chrisCut.${side}Collapsed`) === "1");
  $(`${side}Collapse`).onclick = () => setPanelCollapsed(side, !document.body.classList.contains(`${side}-collapsed`));
}

// The line between the preview and the timeline drags up and down (double click: back to
// the default). The height is a screen layout choice, remembered in this browser.
const TL_MIN = 150;
function clampTimelineHeight(px: number): number {
  const bar = document.querySelector<HTMLElement>("header.bar")?.offsetHeight ?? 40;
  return Math.round(Math.max(TL_MIN, Math.min(px, window.innerHeight - bar - 160)));
}
/** `remember` false while the line is being dragged: the height is stored once, on release. */
function setTimelineHeight(px: number | undefined, remember = true): void {
  if (px === undefined) {
    document.body.style.removeProperty("--tl-h");
    localStorage.removeItem("chrisCut.timelineHeight");
  } else {
    const h = `${clampTimelineHeight(px)}px`;
    if (document.body.style.getPropertyValue("--tl-h") !== h) document.body.style.setProperty("--tl-h", h);
    if (remember) localStorage.setItem("chrisCut.timelineHeight", String(parseFloat(h)));
  }
}
{
  const saved = Number(localStorage.getItem("chrisCut.timelineHeight"));
  if (saved > 0) setTimelineHeight(saved);
  const grip = h("div", { class: "tl-resize", role: "separator", "aria-orientation": "horizontal", "data-tip": t("main.timelineResize") });
  $("timeline").before(grip);
  grip.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    grip.setPointerCapture(e.pointerId);
    const startY = e.clientY;
    const startH = $("timeline").getBoundingClientRect().height;
    document.body.classList.add("tl-resizing");
    // One height per frame, however many moves arrive in it; the release applies the last one.
    let wanted: number | null = null;
    let frame = 0;
    const set = (remember: boolean) => {
      cancelAnimationFrame(frame);
      frame = 0;
      if (wanted !== null) setTimelineHeight(wanted, remember);
    };
    const move = (ev: PointerEvent) => {
      wanted = startH + (startY - ev.clientY);
      frame ||= requestAnimationFrame(() => set(false));
    };
    const up = () => {
      grip.removeEventListener("pointermove", move);
      set(true);
      document.body.classList.remove("tl-resizing");
    };
    grip.addEventListener("pointermove", move);
    grip.addEventListener("pointerup", up, { once: true });
    grip.addEventListener("pointercancel", up, { once: true });
  });
  grip.addEventListener("dblclick", () => setTimelineHeight(undefined));
  window.addEventListener("resize", () => {
    const cur = document.body.style.getPropertyValue("--tl-h");
    if (cur) setTimelineHeight(parseFloat(cur));
  });
}

// The project name in the top bar: click to rename.
$("projectName").addEventListener("click", () => {
  const el = $("projectName");
  if (el.querySelector("input")) return;
  const input = h("input", { class: "project-name-input", value: store.project.name ?? "", "aria-label": t("main.projectName") }) as HTMLInputElement;
  let done = false;
  const finish = (save: boolean) => {
    if (done) return;
    done = true;
    const name = input.value.trim();
    el.replaceChildren();
    if (save && name && name !== store.project.name) store.apply({ ...store.project, name });
    updateHeader();
  };
  input.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.key === "Enter") finish(true);
    else if (e.key === "Escape") finish(false);
  });
  input.addEventListener("blur", () => finish(true));
  el.replaceChildren(input);
  input.select();
});

// ---------- store → views ----------

/**
 * A store event reaches only the views that show what changed:
 *
 * - "project" (an edit, the end of a drag, undo/redo, a project from the
 *   server): the preview always (it compares for itself); the timeline, the
 *   inspector and the library only when the part of the project they draw is
 *   another object than at the last event (the store keeps the objects of
 *   what did not change); the header. All at once: the views are current
 *   when the edit returns.
 * - "transient" (a step of a drag): the preview at once, it is what the
 *   person is looking at; the timeline, the inspector (which only writes the
 *   fields whose value changed) and the header's checks on the next animation
 *   frame, once however many steps arrive in it. The end of the drag is a
 *   "project" event, which draws whatever is still waiting. Never the library.
 * - "selection": the timeline and the inspector, at once.
 * - "media" (the files or the work on them): the preview at once; the
 *   library, the timeline and the inspector on the next frame.
 * - "save" only the save mark, "history" only the header, "view" (another
 *   program changed project.editor) what follows the editor state.
 *
 * While the Text window covers the editor (`covered`), the timeline and the
 * library are not drawn at all, and the inspector holds its own drawing
 * (Inspector.setVisible): they catch up once when the window closes.
 */
type View = "timeline" | "inspector" | "library" | "header";
const VIEWS: View[] = ["timeline", "inspector", "library", "header"];
/** Views waiting for the next animation frame. */
const waiting = new Set<View>();
let waitingFrame = 0;
/** Views that changed while covered, drawn when the window closes. */
const behind = new Set<View>();
let playheadBehind = false;

function drawNow(views: Iterable<View>): void {
  const list = new Set(views);
  // Always in the same order: the timeline first, as the inspector and the header read what the preview resolved.
  for (const v of VIEWS) {
    if (!list.has(v)) continue;
    waiting.delete(v);
    if (covered && (v === "timeline" || v === "library")) behind.add(v);
    else if (v === "timeline") timeline.render();
    else if (v === "inspector") inspector.render();
    else if (v === "library") library.render();
    else updateHeader();
  }
}
/** Everything waiting for the next frame is drawn now (with `more`). */
function drawWaiting(more: View[] = []): void {
  cancelAnimationFrame(waitingFrame);
  waitingFrame = 0;
  drawNow([...waiting, ...more]);
}
function drawSoon(views: View[]): void {
  for (const v of views) waiting.add(v);
  waitingFrame ||= requestAnimationFrame(() => drawWaiting());
}

/** The Text window opened or closed over the editor. */
function editorCovered(on: boolean): void {
  covered = on;
  inspectorShown();
  if (on) return;
  const views = [...behind];
  behind.clear();
  drawNow(views);
  if (playheadBehind) timeline.setTime(engine.time, false);
  playheadBehind = false;
}
/** The inspector draws only while it is on screen (not under the Text window, not collapsed). */
function inspectorShown(): void {
  inspector.setVisible(!covered && !document.body.classList.contains("right-collapsed"));
}

/** The project and the files' state the views were last told about (the project's parts are compared by identity, as the store's contract allows). */
let told: { project: typeof store.project; state: typeof store.snapshot } | null = null;
/** The views that draw something that is not the same object as at the last event. */
function changedViews(): View[] {
  const p = store.project as Record<string, unknown>;
  const was = told;
  // `state`: what the server knows about the files; the store replaces the object only when it takes a new one (a project from another program can bring one).
  told = { project: store.project, state: store.snapshot };
  if (!was || was.state !== told.state) return VIEWS;
  const old = was.project as Record<string, unknown>;
  const differs = new Set<string>();
  for (const k of new Set([...Object.keys(old), ...Object.keys(p)])) if (old[k] !== p[k]) differs.add(k);
  // The editor state has its own events ("view", "selection"); the name is not drawn on the timeline.
  // Everything else counts as content, so a part of the project added later redraws by default.
  differs.delete("editor");
  const name = differs.delete("name");
  const content = differs.size > 0;
  const views: View[] = [];
  if (content) views.push("timeline");
  // The inspector also shows the project's name; it compares the rest for itself and writes only the fields that changed.
  if (content || name) views.push("inspector");
  // The library lists the files and marks the ones in use.
  if (differs.has("assets") || differs.has("clips")) views.push("library");
  return views;
}

let fontsLoaded = "";
store.on((reason) => {
  switch (reason) {
    case "project":
      // The snapshot may carry media info for assets added outside the UI (agent, chat, recursos).
      engine.setSnapshot({ ...store.snapshot, project: store.project });
      // The inspector and the header also show what is not the project (the selection an edit fixed, undo/redo, the file's problems).
      drawWaiting([...changedViews(), "inspector", "header"]);
      break;
    case "transient":
      engine.setSnapshot({ ...store.snapshot, project: store.project });
      drawSoon([...changedViews().filter((v) => v !== "library"), "header"]);
      break;
    case "selection":
      drawWaiting(["timeline", "inspector"]);
      break;
    case "media":
      engine.setSnapshot({ ...store.snapshot, project: store.project });
      // "Improve voice", "Remove background" and the caption animation show their state in the inspector (it compares what it shows of them).
      drawSoon(["library", "timeline", "inspector"]);
      break;
    case "save":
      updateSaveState();
      return;
    case "view":
      applyView();
      return;
    case "history":
      updateHeader();
      return;
  }
  const fonts = store.snapshot?.fonts ?? [];
  if (fonts.join() !== fontsLoaded) {
    fontsLoaded = fonts.join();
    void loadProjectFonts(fonts).then(() => engine.setProject(store.project));
  }
});

/** Follows project.editor: on load, and when an agent (or the chat) changes it in the project file. */
function applyView(): void {
  const v = store.view;
  timeline.applyView();
  // The selection may be another one: the inspector compares it for itself.
  inspector.render();
  if (v.playhead !== undefined && Math.abs(v.playhead - engine.time) > 0.5 / engine.fps && !engine.playing) {
    stopShuttle();
    engine.seek(v.playhead);
  }
  const hq = v.originalWhenPaused ?? true;
  $<HTMLInputElement>("hq").checked = hq;
  engine.hqWhenPaused = hq;
  const tab = v.panel ?? "library";
  if (tab === "script" ? !textWin.open : $(tab).hidden || textWin.open) showTab(tab);
  if (v.chatOpen !== undefined && v.chatOpen !== document.body.classList.contains("chat-open")) setChatOpen(v.chatOpen);
}

/** Saves the playhead in project.editor when it stops moving. */
function savePlayhead(): void {
  if (!store.project || engine.playing || shuttleRate) return;
  const t = Math.round(engine.time * 1000) / 1000;
  store.setView({ playhead: t > 0 ? t : undefined });
}

/** The project file on disk is invalid: shown until it is fixed. */
let fileError = "";
/** Its code: "project_too_new" adds the update button to the message. */
let fileErrorCode = "";

/** Writes a text only when it is another one. */
function setText(el: HTMLElement, text: string): void {
  if (el.textContent !== text) el.textContent = text;
}

/** What the header shows now: each part is written only when it changes. */
const header = { name: null as string | null, format: null as unknown };
function updateHeader(): void {
  const p = store.project;
  const nameEl = $("projectName");
  const name = p.name ?? store.snapshot.file;
  // Being renamed: the field is there instead (it calls this again when it is done, with nothing drawn).
  if (nameEl.querySelector("input")) header.name = null;
  else if (name !== header.name || !nameEl.firstChild) {
    header.name = name;
    nameEl.replaceChildren(inlineIcon("video", 13), h("span", { class: "project-name-text" }, name));
  }
  const title = `${p.name ?? t("main.untitled")} — ChrisCut`;
  if (document.title !== title) document.title = title;
  if (header.format !== p.format) {
    header.format = p.format;
    formatMenu.update();
  }
  if (!sequence.isOpen) setText($("duration"), fmtTime(engine.duration, engine.fps));
  const undo = $<HTMLButtonElement>("undo");
  const redo = $<HTMLButtonElement>("redo");
  if (undo.disabled === store.canUndo) undo.disabled = !store.canUndo;
  if (redo.disabled === store.canRedo) redo.disabled = !store.canRedo;
  const problems = [fileError, store.snapshot.error, store.snapshot.missing.length ? t("main.missingFiles", { missing: store.snapshot.missing.map((id) => (store.snapshot.mediaErrors?.[id] ? `${id} (${store.snapshot.mediaErrors[id]})` : id)).join(", ") }) : ""].filter(Boolean);
  if (problems.length) showMessage(problems.join("\n"), "error", fileError && fileErrorCode === PROJECT_TOO_NEW ? updateButton() : undefined);
  // An empty project is not a problem in the editor (the media panel already says what to do).
  const warnings = engine.timeline?.warnings.filter((w) => w !== t("timelineCore.emptyProject")) ?? [];
  if (problems.length) return;
  if (warnings.length) showMessage(warnings.join("\n"), "warn");
  else hideMessage("auto");
}

/** The save mark as it shows now: the store says "save" far more often than the mark changes (every view change arms a save). */
let saveShown = "";
function updateSaveState(): void {
  const s = store.saveState;
  const key = s === "error" ? `error\n${store.saveError}` : s;
  // A failure is always told, the same one again too (the store says it again on purpose): the person may have closed the message of the last one.
  if (s === "error") showMessage(store.saveError, "error");
  if (key === saveShown) return;
  saveShown = key;
  const el = $("save");
  el.className = `save ${s}`;
  el.textContent = { saved: t("main.saved"), pending: t("main.changed"), saving: t("main.saving"), error: t("main.saveError") }[s];
  el.title = s === "error" ? store.saveError : t("main.autosaveTip");
}

let messageOwner = "";
let messageTimer = 0;
/**
 * The message over the preview. Information goes away by itself (warnings a little later,
 * errors stay until clicked); the pointer over it holds it. Its ✕ (or a click) closes it.
 */
function showMessage(text: string, kind: "error" | "warn" | "info" = "error", action?: HTMLElement): void {
  const m = $("message");
  clearTimeout(messageTimer);
  // The same message is already up (the header says its warnings again on every edit): only its time starts over.
  if (text && !action && !m.hidden && m.className === `message ${kind}` && !m.querySelector(".message-action") && m.firstElementChild?.textContent === text) {
    messageOwner = kind === "error" ? "user" : "auto";
    if (kind !== "error") armMessageTimer(kind === "info" ? 5000 : 10000);
    return;
  }
  m.hidden = !text;
  m.replaceChildren(h("span", { class: "message-text" }, text), h("span", { class: "message-x", "aria-label": t("common.close") }, inlineIcon("close", 12)));
  if (action) m.append(h("div", { class: "message-action" }, action));
  m.className = `message ${kind}`;
  messageOwner = kind === "error" ? "user" : "auto";
  if (text && !action && kind !== "error") armMessageTimer(kind === "info" ? 5000 : 10000);
}
function armMessageTimer(ms: number): void {
  clearTimeout(messageTimer);
  messageTimer = window.setTimeout(() => {
    if ($("message").matches(":hover")) armMessageTimer(1500);
    else $("message").hidden = true;
  }, ms);
}
function hideMessage(owner: "auto" | "user"): void {
  if (owner === "auto" && messageOwner === "user") return;
  clearTimeout(messageTimer);
  $("message").hidden = true;
}
$("message").onclick = (e) => {
  // A button of its own (e.g. "Update") does its job; anywhere else closes it.
  if (!(e.target as HTMLElement).closest(".message-action")) hideMessage("user");
};

// ---------- engine → views ----------

engine.on("error", (msg) => showMessage(msg, "error"));
engine.on("time", (t) => {
  if (!sequence.isOpen) setText($("time"), fmtTime(t, engine.fps));
  // Under the Text window the playhead of the timeline is set once, when the window closes; the inspector follows the time only while it shows (Inspector.setVisible).
  if (covered) playheadBehind = true;
  else timeline.setTime(t, engine.playing || shuttleRate !== 0);
  inspector.onTime();
  text.onTime();
  savePlayhead();
});
engine.on("state", ({ playing }) => {
  if (!sequence.isOpen) setIcon($("play"), playing ? "pause" : "play");
  savePlayhead();
});
engine.on("timeline", () => !sequence.isOpen && setText($("duration"), fmtTime(engine.duration, engine.fps)));

// ---------- layout ----------

/**
 * The preview fills its stage. The stage's ResizeObserver is the only caller:
 * it hands over the size the browser just laid out (nothing is measured here,
 * so no layout is forced) once per frame, whatever resized it (the window,
 * a panel, the chat column, the timeline's height, the Text window).
 * While the size keeps changing (a line or the window's edge being dragged)
 * the canvas is not reallocated on every frame: the first change applies at
 * once, the following ones at most every FIT_EVERY ms, and the last one always.
 */
const FIT_EVERY = 50;
let fitSize: { width: number; height: number } | null = null;
let fitAt = -Infinity;
let fitTimer = 0;
function fit(): void {
  clearTimeout(fitTimer);
  fitTimer = 0;
  fitAt = performance.now();
  // A stage that is not on screen (its size is 0) keeps the last size.
  if (fitSize && fitSize.width > 0 && fitSize.height > 0) engine.setDisplaySize(fitSize.width, fitSize.height);
}
new ResizeObserver((entries) => {
  const box = entries[entries.length - 1].contentRect;
  // The stage's padding (12px a side) is outside the content box: the same numbers as its border box less 24.
  fitSize = { width: box.width, height: box.height };
  const wait = fitAt + FIT_EVERY - performance.now();
  if (wait <= 0) fit();
  else fitTimer ||= window.setTimeout(fit, wait);
}).observe($("stage"));

// ---------- controls ----------

// The transport drives the sequence while one is open.
$("play").onclick = () => (sequence.isOpen ? sequence.toggle() : engine.toggle());
$("prevFrame").onclick = () => (sequence.isOpen ? sequence.step(-1) : engine.step(-1));
$("nextFrame").onclick = () => (sequence.isOpen ? sequence.step(1) : engine.step(1));
$("toStart").onclick = () => (sequence.isOpen ? sequence.seek(0) : seek(0));
$("toEnd").onclick = () => (sequence.isOpen ? sequence.seek(Infinity) : seek(engine.duration));
$("undo").onclick = () => store.undo();
$("redo").onclick = () => store.redo();
$<HTMLInputElement>("hq").onchange = (e) => {
  engine.hqWhenPaused = (e.target as HTMLInputElement).checked;
  store.setView({ originalWhenPaused: engine.hqWhenPaused ? undefined : false });
};
// The format: one button, presets and a custom size in its menu.
const formatMenu = new FormatMenu($("aspect"), { project: () => store.project, set: (aspect, size) => store.apply(changeFormat(store.project, aspect, size)) });

// ---------- J / K / L shuttle ----------

let shuttleRate = 0;
let shuttleFrame = 0;
let shuttleLast = 0;
function stopShuttle(): void {
  if (!shuttleRate) return;
  shuttleRate = 0;
  cancelAnimationFrame(shuttleFrame);
  engine.seek(Math.round(engine.time * engine.fps) / engine.fps);
}
/** L: 1×, 2×, 4× forward; J: the same backwards; K stops. 1× forward is normal playback. */
function shuttle(dir: 1 | -1): void {
  const cur = shuttleRate || (engine.playing ? 1 : 0);
  const next = Math.sign(cur) === dir ? Math.min(4, Math.abs(cur) * 2) * dir : dir;
  stopShuttle();
  if (next === 1) {
    engine.play();
    return;
  }
  engine.pause();
  shuttleRate = next;
  shuttleLast = performance.now();
  const tick = (now: number) => {
    if (!shuttleRate) return;
    const t = engine.time + ((now - shuttleLast) / 1000) * shuttleRate;
    shuttleLast = now;
    engine.seek(t);
    if (t <= 0 || t >= engine.duration) return stopShuttle();
    shuttleFrame = requestAnimationFrame(tick);
  };
  shuttleFrame = requestAnimationFrame(tick);
}
const stop = () => {
  stopShuttle();
  engine.pause();
};

// ---------- keyframes from the keyboard ----------

function selectedClip() {
  const s = store.selection;
  return s?.kind === "clip" ? store.project.clips.find((c) => c.id === s.id) : undefined;
}

/** Alt+K: toggles a keyframe at the playhead on every animated property of the selected clip. */
function toggleKeyframesAtPlayhead(): void {
  const c = selectedClip();
  const tl = engine.timeline;
  if (!c || !tl) return;
  const props = ANIMATABLE.filter((p) => c.keyframes?.[p]?.length);
  if (!props.length) {
    showMessage(t("main.keyframeHint"), "info");
    return;
  }
  let p = store.project;
  for (const prop of props) p = toggleKeyframe(p, c.id, prop, engine.time - c.start, tl);
  store.apply(p);
}

/** [ / ]: playhead to the previous/next keyframe of the selected clip. */
function goToKeyframe(dir: -1 | 1): void {
  const c = selectedClip();
  if (!c) return;
  const half = 0.5 / engine.fps;
  const times = keyframeTimes(c).map((k) => k + c.start);
  const to = dir > 0 ? times.find((x) => x > engine.time + half) : [...times].reverse().find((x) => x < engine.time - half);
  if (to !== undefined) seek(to);
}

// ---------- shortcuts (Premiere-style; list in ui/shortcuts.ts) ----------

function setMark(which: "in" | "out"): void {
  const m = { ...marks(), [which]: Math.round(engine.time * 1000) / 1000 };
  if (m.in !== undefined && m.out !== undefined && m.out <= m.in) m[which === "in" ? "out" : "in"] = undefined;
  store.setView(m);
  timeline.render();
}

// A click outside the text fields gives the keyboard back to the editing shortcuts:
// the timeline and the preview don't take the focus, so the last field used would keep
// it (and Space would type there instead of playing).
const EDITABLE = "input:not([type=checkbox]):not([type=radio]):not([type=range]):not([type=color]), textarea, select, [contenteditable]";
document.addEventListener(
  "pointerdown",
  (e) => {
    const t = e.target as Element | null;
    // Only the areas that never take the focus themselves: elsewhere the browser moves it as usual.
    if (!t || t.closest(EDITABLE) || t.closest(".code-pane") || !t.closest("#timeline, #stage, .transport")) return;
    const a = document.activeElement as HTMLElement | null;
    if (a && a !== document.body && (a.matches(EDITABLE) || a.matches("button, input"))) a.blur();
  },
  true,
);

/** Where the last click was: Ctrl+A acts there. */
let lastArea: "chat" | "other" = "other";
document.addEventListener("pointerdown", (e) => (lastArea = (e.target as Element | null)?.closest?.(".chat") ? "chat" : "other"), true);
function pageTextSelected(): boolean {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || !sel.toString().trim()) return false;
  const n = sel.anchorNode;
  const el = n instanceof Element ? n : n?.parentElement;
  return !el?.closest("#timeline");
}

window.addEventListener("keydown", (e) => {
  // Text screen focused: Delete, arrows, copy / cut / paste, find / replace and Enter act on its words.
  if (text.handleKey(e)) return;
  const el = e.target as HTMLElement;
  if (el.closest(`${EDITABLE}, dialog`)) return;
  // The Text window: Esc (nothing left to cancel in it) goes back to the timeline.
  if (textWin.open && e.key === "Escape" && !document.querySelector(".script-pop, .cap-pop")) {
    e.preventDefault();
    showTab(tabBeforeText);
    return;
  }
  // A sequence is open: its own playback, keyframes and Esc (back to the project).
  if (sequence.handleKey(e)) return;
  // A focused button or checkbox would also take Space / Enter as a click.
  if ((e.key === " " || e.key === "Enter") && el.closest("button, input, label")) e.preventDefault();
  // "?" first: on Brazilian keyboards it can be AltGr + W (Ctrl + Alt + W on Windows), which would
  // otherwise read as a Ctrl shortcut or as W (ripple trim).
  if (isHelpKey(e)) {
    e.preventDefault();
    toggleShortcutsHelp();
    return;
  }
  const mod = e.ctrlKey || e.metaKey;
  const k = e.key.toLowerCase();
  const code = e.code;
  // Text selected on the page (a chat answer, a tooltip…): Ctrl+C copies it, not the timeline's clip.
  if (mod && !e.shiftKey && (code === "KeyC" || code === "KeyX") && pageTextSelected()) return;
  // Ctrl+A selects the timeline unless the last click was in the chat (there it selects its text).
  if (mod && !e.shiftKey && code === "KeyA" && lastArea === "chat") return;
  const frames = e.shiftKey ? 5 : 1;
  // The D key by position (any layout, CapsLock); by its letter when the event has no key position
  // (some remote desktops, virtual keyboards and key remappers on Windows send an empty code).
  const keyD = code === "KeyD" || (!code.startsWith("Key") && k === "d");

  if (mod) {
    if (k === "z" && !e.shiftKey) store.undo();
    else if (k === "y" || (k === "z" && e.shiftKey)) store.redo();
    else if (code === "KeyK") timeline.splitAtPlayhead(e.shiftKey);
    else if (keyD && e.shiftKey) timeline.duplicateSelected();
    else if (keyD) timeline.dissolveShortcut();
    else if (code === "KeyA") timeline.selectAll();
    else if (code === "KeyC") timeline.copySelected();
    else if (code === "KeyX" && e.shiftKey) {
      store.setView({ in: undefined, out: undefined });
      timeline.render();
    } else if (code === "KeyX") timeline.cutSelected();
    else if (code === "KeyV") timeline.paste();
    else if (code === "KeyS") void store.flush();
    else if (code === "KeyM" && e.shiftKey) void renderDialog.quickDraft();
    else if (code === "KeyM") void renderDialog.open();
    else if (e.key === ".") focusChat();
    else return;
  } else if (e.altKey) {
    if (e.key === "ArrowLeft") timeline.nudgeSelected(-frames);
    else if (e.key === "ArrowRight") timeline.nudgeSelected(frames);
    else if (code === "KeyK") toggleKeyframesAtPlayhead();
    else return;
  } else if (e.key === " ") {
    if (shuttleRate) stop();
    else engine.toggle();
  } else if (code === "KeyL") shuttle(1);
  else if (code === "KeyJ") shuttle(-1);
  else if (code === "KeyK") stop();
  else if (e.key === "ArrowLeft") {
    stopShuttle();
    engine.step(-frames);
  } else if (e.key === "ArrowRight") {
    stopShuttle();
    engine.step(frames);
  } else if (e.key === "ArrowUp") timeline.goToEdit(-1);
  else if (e.key === "ArrowDown") timeline.goToEdit(1);
  else if (e.key === "Home") seek(0);
  else if (e.key === "End") seek(engine.duration);
  else if (code === "KeyI" && e.shiftKey) marks().in !== undefined && seek(marks().in!);
  else if (code === "KeyO" && e.shiftKey) marks().out !== undefined && seek(marks().out!);
  else if (code === "KeyI") setMark("in");
  else if (code === "KeyO") setMark("out");
  else if (code === "KeyV") timeline.setTool("select");
  else if (code === "KeyC") timeline.setTool("razor");
  else if (code === "KeyS") timeline.toggleMagnet();
  else if (code === "KeyT") showTab(textWin.open ? tabBeforeText : "script");
  else if (code === "KeyQ") timeline.rippleTrimAtPlayhead("start");
  else if (code === "KeyW") timeline.rippleTrimAtPlayhead("end");
  else if (e.key === "=" || e.key === "+") timeline.zoomIn();
  else if (e.key === "-" || e.key === "_") timeline.zoomOut();
  else if (e.key === "\\") timeline.zoomFit();
  else if (e.key === "[") goToKeyframe(-1);
  else if (e.key === "]") goToKeyframe(1);
  else if (e.key === "Delete" || e.key === "Backspace") {
    if (e.shiftKey) timeline.rippleDeleteSelected();
    else timeline.deleteSelected();
  } else if (e.key === "Escape") {
    handles.cancelPick();
    if (timeline.currentTool !== "select") timeline.setTool("select");
    else if (!timeline.clearGroup()) store.select(null);
  } else return;
  e.preventDefault();
});
$("help").onclick = () => toggleShortcutsHelp();
$("settings").onclick = () => void openSettings(showMessage, (v) => (applySettings(v), void chat.load()));
$("about").onclick = () => void openAbout(showMessage);
// Desktop app menu (File › Settings, Help › Shortcuts, Help › About).
desktop?.onMenu((cmd) => {
  if (cmd === "settings") $("settings").click();
  else if (cmd === "about") $("about").click();
  else if (cmd === "export-project") void exportDialog.open();
  else if (cmd === "render") void renderDialog.open();
  else if (cmd === "drive-import") $("driveImport").click();
  else if (cmd === "shortcuts") toggleShortcutsHelp();
});

function focusChat(): void {
  // Docked in another screen: it is already there, not in the column.
  if (chat.where === "timeline" && !document.body.classList.contains("chat-open")) setChatOpen(true);
  chat.focus();
}
// "Ask the AI" buttons elsewhere (the caption animation cards): the chat with a prompt to complete.
setAskAssistant((text) => {
  focusChat();
  chat.prefill(text);
});

const exportDialog = new ExportDialog(store, { message: showMessage });
$("exportProject").onclick = () => void exportDialog.open();
// Abrir projeto do Google Drive: downloads it, then opens it like "Abrir projeto".
$("driveImport").onclick = () =>
  void openDriveImport({
    message: showMessage,
    open: async (file) => {
      await store.flush().catch(() => {});
      if (desktop?.openRecent) return desktop.openRecent(file);
      await api.openProject(file);
      location.reload();
    },
  });

// Renderizar: the dialog (quality, part, file, performance); Ctrl+Shift+M renders a draft at once.
const renderDialog = new RenderDialog({
  message: showMessage,
  flush: () => store.flush(),
  marks,
  timeline: () => (engine.timeline ? { width: engine.timeline.width, height: engine.timeline.height, fps: engine.timeline.fps, duration: engine.timeline.duration } : null),
  started: (job) => showJob(job),
});
$("render").onclick = () => void renderDialog.open();

// ---------- jobs ----------

/**
 * Preview copies (videos and animations) being prepared: one quiet mark next
 * to "Saved" (spinner and %), the list in its tooltip. No cards for them;
 * only a failure gets one.
 */
const prepJobs = new Map<string, JobSummary>();
function updatePrep(job: JobSummary): void {
  if (job.status === "running" || job.status === "queued") prepJobs.set(job.id, job);
  else prepJobs.delete(job.id);
  const el = $("prep");
  el.hidden = prepJobs.size === 0;
  if (el.hidden) return;
  const list = [...prepJobs.values()];
  const running = list.filter((j) => j.status === "running");
  const pct = running.length ? Math.round((running.reduce((a, j) => a + j.progress, 0) / running.length) * 100) : 0;
  el.innerHTML = `${icon("refresh")}<span class="prep-n">${list.length > 1 ? `${list.length} · ` : ""}${pct}%</span>`;
  const lines = list.map((j) => `${j.label} — ${j.status === "queued" ? t("main.prepQueued") : `${Math.round(j.progress * 100)}%`}`);
  el.dataset.tip = [t("main.prepTitle"), ...lines].join("\n");
  el.setAttribute("aria-label", t("main.prepTitle"));
}

const jobEls = new Map<string, HTMLDivElement>();
function showJob(job: JobSummary): void {
  if (job.type === "proxy") {
    updatePrep(job);
    if (job.status !== "error") return;
  }
  // Background work shown elsewhere (an animation's render when idle: on its clip) only says something when it fails.
  if (job.quiet && job.status !== "error" && !jobEls.has(job.id)) return;
  let el = jobEls.get(job.id);
  if (!el) {
    el = document.createElement("div");
    jobEls.set(job.id, el);
    $("jobs").prepend(el);
  }
  const pct = Math.round(job.progress * 100);
  const stage =
    job.type === "transcribe" || job.type === "export" ? (job.stage ?? "") : job.stage === "proxies" ? t("main.stagePreparingProxies") : job.type === "proxy" || job.type === "voice" || job.type === "speech" || job.type === "cutout" ? "" : "render";
  el.className = `job ${job.status}`;
  const title =
    job.type === "proxy" ? t("main.jobProxy", { label: job.label }) : job.type === "voice" ? t("voice.job", { label: job.label }) : job.type === "speech" ? t("ducking.job", { label: job.label }) : job.type === "cutout" ? t("cutout.job", { label: job.label }) : job.type === "transcribe" ? t("main.jobTranscribe", { label: job.label }) : job.type === "export" ? t("main.jobExport", { label: job.label }) : job.label === "render (draft)" ? t("main.jobDraft") : t("main.jobFinal");
  let body = "";
  if (job.status === "done" && job.type === "render") {
    const out = (job.result as { output?: string })?.output ?? "";
    body = `<div>${t("main.ready")} <a href="${api.outputUrl(job.id)}" target="_blank">${t("main.openVideo")}</a></div><div class="path" title="${escapeHtml(out)}">${escapeHtml(out.split(/[\\/]/).pop() ?? "")}</div>`;
  } else if (job.status === "error") {
    body = `<div>${escapeHtml(job.error ?? t("main.error"))}</div>`;
  } else if (job.status === "running" || job.status === "queued") {
    body = `<div class="bar-bg"><div class="bar-fg" style="width:${pct}%"></div></div>`;
  }
  el.innerHTML = `<div class="row"><b class="t" title="${escapeHtml(title)}">${title}</b><span class="st">${job.status === "running" ? `${stage} ${pct}%`.trim() : statusLabel(job.status)}</span>
    <button class="x ib sm flat" data-tip="${job.status === "running" || job.status === "queued" ? t("common.cancel") : t("common.close")}" aria-label="${job.status === "running" || job.status === "queued" ? t("common.cancel") : t("common.close")}">${icon("close")}</button></div>${body}`;
  el.querySelector<HTMLButtonElement>(".x")!.onclick = () => {
    if (job.status === "running" || job.status === "queued") void api.cancel(job.id);
    else {
      el!.remove();
      jobEls.delete(job.id);
    }
  };
  scheduleDismiss(job, el);
}

/**
 * Finished notices go away by themselves: at once for the background ones
 * (proxies, transcription), a while for a canceled job, longer for a result or an
 * error (they hold while the pointer is over them).
 */
const dismissTimers = new Map<string, ReturnType<typeof setTimeout>>();
function scheduleDismiss(job: JobSummary, el: HTMLDivElement): void {
  clearTimeout(dismissTimers.get(job.id));
  dismissTimers.delete(job.id);
  if (job.status === "running" || job.status === "queued") return;
  const background = job.type === "proxy" || job.type === "transcribe" || job.type === "voice" || job.type === "speech" || job.type === "cutout";
  // A background job canceled because a newer one replaced it is not news.
  const ms = job.status === "done" ? (background ? 1500 : 15000) : job.status === "canceled" ? (background ? 800 : 4000) : 12000;
  const remove = () => {
    if (el.matches(":hover")) return void dismissTimers.set(job.id, setTimeout(remove, 2000));
    el.classList.add("leaving");
    setTimeout(() => {
      el.remove();
      if (jobEls.get(job.id) === el) jobEls.delete(job.id);
    }, 250);
    dismissTimers.delete(job.id);
  };
  dismissTimers.set(job.id, setTimeout(remove, ms));
}
function statusLabel(s: JobSummary["status"]): string {
  return { queued: t("main.queued"), running: "", done: t("main.done"), error: t("main.error"), canceled: t("main.canceled") }[s];
}
function escapeHtml(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
}

// ---------- boot ----------

/** The events socket was up at least once (a later drop is reported). */
let wasConnected = false;
connectEvents(
  (ev) => {
    if (ev.type === "project") {
      // "hello" carries nothing: the page reads the project itself (`booted`).
      if (ev.snapshot && store.project) store.receive(ev.snapshot);
    } else if (ev.type === "media") store.receiveMedia(ev.state);
    else if (ev.type === "editor") store.receiveEditor(ev.editor, ev.key);
    else if (ev.type === "job") {
      showJob(ev.job);
      text.onJob(ev.job);
      exportDialog.onJob(ev.job);
      renderDialog.onJob(ev.job);
    } else if (ev.type === "transcript") {
      loadTranscripts();
      text.onTranscript(ev.assetId);
    }
    else if (ev.type === "chat") chat.onEvent(ev.event);
    else if (ev.type === "recursos" && !$("recursos").hidden) void recursos.load();
    else if (ev.type === "agent") {
      chat.onAgent(ev.status);
      agentsClaudeStatus(ev.status);
    } else if (ev.type === "agents") {
      agentsChanged();
      void chat.onAgents();
    } else if (ev.type === "memory") settingsMemoryChanged();
    else if (ev.type === "drive") notifyDrive();
    else if (ev.type === "error") showMessage(ev.message, "error");
    else if (ev.type === "file-error") {
      fileError = ev.message ? t("main.fileError", { message: ev.message }) : "";
      fileErrorCode = (ev.message && ev.code) || "";
      updateHeader();
    }
  },
  (on) => {
    // Nothing to show while connected: only a lost connection is news.
    const status = $("status");
    status.hidden = on;
    status.innerHTML = on ? "" : `<span class="dot"></span>${t("main.disconnected")}`;
    if (!on && wasConnected) showMessage(t("main.disconnected"), "error");
    wasConnected = on;
    if (on) {
      void chat.load();
      loadTranscripts();
    }
  },
);

/**
 * The page's first frame: laid out, the views' resize observers called once (each
 * redraws its view), painted. The project is drawn after it, so the observers' first
 * call finds empty views instead of drawing a long project a second time. A window
 * that gets no frames (hidden, not shown yet) does not wait.
 */
const firstFrame = document.hidden
  ? Promise.resolve()
  : new Promise<void>((done) => {
      requestAnimationFrame(() => setTimeout(done, 0));
      setTimeout(done, 250);
    });

const booted = (early.project ?? api.project()).then(async (s) => {
  await firstFrame;
  const fonts = s.fonts?.length ? loadProjectFonts(s.fonts) : null;
  if (fonts) fontsLoaded = s.fonts.join();
  // Only captions are drawn by this page with the project's fonts (animations load
  // their own): with captions the first frame waits for the fonts, so it never shows
  // them in another font; without, nothing on screen needs the fonts and it paints now.
  if (fonts && s.project.subtitles.items.length) await fonts;
  engine.setSnapshot(s);
  store.receive(s);
  fit();
  // Loaded after the first frame: a caption written from now on is laid out with them.
  if (fonts) await fonts.then(() => engine.setProject(store.project));
});
booted.catch((e: Error) => showMessage(t("main.loadError", { message: e.message }), "error"));
window.addEventListener("beforeunload", (e) => {
  if (store.saveState === "pending" || store.saveState === "saving") {
    void store.flush();
    // Only an edit is worth the "leave page?" question, not the playhead or the zoom.
    if (store.unsavedEdits) e.preventDefault();
  }
});

// Automation hook for agents and tests (Playwright): window.chrisCut.
declare global {
  interface Window {
    chrisCut: {
      engine: PreviewEngine;
      perf: typeof perf;
      store: EditorStore;
      booted: Promise<void>;
      sequence: SequenceEditor;
      text: TextScreen;
      chat: ChatPanel;
      assistant: AssistantDock;
      seek: (t: number) => Promise<void>;
      state: () => { time: number; duration: number; playing: boolean; clips: number; saveState: string; selection: unknown };
    };
  }
}
window.chrisCut = {
  engine,
  store,
  perf,
  booted,
  sequence,
  text,
  chat,
  assistant,
  seek: async (t) => {
    await booted;
    engine.pause();
    engine.seek(t);
    await engine.ready();
  },
  state: () => ({
    time: engine.time,
    duration: engine.duration,
    playing: engine.playing,
    clips: engine.timeline?.clips.length ?? 0,
    saveState: store.saveState,
    selection: store.selection,
  }),
};
