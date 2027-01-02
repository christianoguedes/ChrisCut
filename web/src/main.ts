/** UI shell: wires the store, the preview engine, the panels and the server together. */
import { applyIcons, icon, inlineIcon, setIcon } from "./ui/icons.js";
import { PreviewZoom } from "./ui/preview-zoom.js";
import { PreviewSpeed } from "./ui/preview-speed.js";
import { FormatMenu } from "./ui/format-menu.js";
import { h, leftText } from "./ui/dom.js";
import { PROJECT_TOO_NEW, updateButton } from "./ui/update-required.js";
import { installTooltips } from "./ui/tooltip.js";
import { api, connectEvents } from "./api.js";
import { PreviewEngine } from "./engine/engine.js";
import { watchUserActivity } from "./activity.js";
import { loadProjectFonts } from "./fonts.js";
import { rememberCaptionStyle, setCaptionDefaults } from "./caption-defaults.js";
import { EditorStore } from "./state/store.js";
import { PreviewHandles } from "./ui/handles.js";
import { Inspector } from "./ui/inspector.js";
import { flipSelected } from "./ui/flip.js";
import { Library } from "./ui/library.js";
import { fileNameOf, locateFile, MissingCard } from "./ui/relink.js";
import { ChatPanel, markdown, setAskAssistant, type AssistantDock } from "./ui/chat.js";
import { AutoEditCard } from "./ui/auto-edit.js";
import { autoEditContext } from "../../src/core/auto-edit.js";
import { chatExampleContext, type ChatExampleContext } from "../../src/core/chat-examples.js";
import { linkSeconds, timeLinkTarget } from "../../src/core/time-link.js";
import { ReframeCheck } from "./ui/reframe-check.js";
import { SoundsPanel } from "./ui/sounds.js";
import { TextScreen } from "./ui/text-screen.js";
import { TextMode, type PreviewMap } from "./ui/text-mode.js";
import { RecursosPanel, useRecurso, type RecursosEnv } from "./ui/recursos.js";
import type { RecursoCategory } from "../../src/server/types.js";
import { isHelpKey, toggleShortcutsHelp } from "./ui/shortcuts.js";
import { onLanguageReload, openSettings, settingsMemoryChanged } from "./ui/settings.js";
import { agentsChanged, agentsClaudeStatus } from "./ui/agents-panel.js";
import { openAbout } from "./ui/about.js";
import { ExportDialog } from "./ui/export.js";
import { RenderDialog } from "./ui/render.js";
import { notifyDrive, openDriveImport } from "./ui/drive.js";
import { desktop } from "./desktop.js";
import { fmtTime, TimelineView } from "./ui/timeline.js";
import { RangeChip } from "./ui/range-chip.js";
import { markAt, marksRange, type Marks } from "../../src/core/marks.js";
import { shotsOf } from "../../src/core/journey.js";
import { SequenceEditor } from "./ui/sequence.js";
import { openReframeDialog } from "./ui/reframe-dialog.js";
import { openMulticamDialog } from "./ui/multicam-dialog.js";
import { FootageSearch } from "./ui/footage-search.js";
import { openMediaWindow, type MediaWindowAt } from "./ui/media-window.js";
import { BackgroundMark } from "./ui/background-mark.js";
import { AppUpdateMark } from "./ui/app-update.js";
import type { ReframeSettings } from "../../src/core/reframe.js";
import { addClip, addTrack, applyDissolve, changeFormat, emptyTrack, keyframeTimes, lengthOf, toggleKeyframe, type Side } from "../../src/core/edit.js";
import { frameSize, KEYFRAME_PROPS as ANIMATABLE, type Aspect, type Project, type SubtitleStyle } from "../../src/schema/project.js";
import type { JobSummary, SettingsView } from "../../src/server/types.js";
import { t, tn } from "../../src/i18n/index.js";
// The screens of Text mode register themselves (web/src/ui/text-mode.ts).
import "./ui/text-steps/sources.js";
import "./ui/text-steps/passages.js";
import "./ui/text-steps/transcribing.js";
import "./ui/text-steps/cuts.js";
import "./ui/text-steps/finding.js";
import "./ui/text-steps/captions-step.js";
import { JourneyMode } from "./ui/journey/journey-mode.js";
import { Stretches } from "./ui/stretches.js";
import "./ui/journey/screens/request.js";
import "./ui/journey/screens/waiting.js";
import "./ui/journey/screens/text.js";
import "./ui/journey/screens/script.js";
import "./ui/journey/screens/framing.js";
import "./ui/journey/screens/narration.js";
import "./ui/journey/screens/music.js";
import "./ui/journey/screens/captions.js";
import "./ui/journey/screens/summary.js";
import "./ui/journey/screens/building.js";
import "./ui/journey/screens/review.js";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
applyIcons();
installTooltips();

const store = new EditorStore();
// A change of language reloads the page: what was done is saved first and can still be undone after it.
onLanguageReload(async () => {
  await store.flush();
  store.keepHistory();
});
store.onConflict = () =>
  showMessage(t("main.fileChangedOutside"), "warn");
const engine = new PreviewEngine($<HTMLCanvasElement>("preview"), $("overlay"), $("media"));
const previewZoom = new PreviewZoom($("help"), $("stage"), { get: () => engine.previewZoom, fit: () => engine.fitScale, set: (z) => engine.setZoom(z) });
watchUserActivity();
/** J / K / L, the speed chip and the badge on the picture; every way to play or stop goes through it. */
const speed: PreviewSpeed = new PreviewSpeed({
  engine,
  chip: $<HTMLButtonElement>("speed"),
  viewport: $("viewport"),
  changed: () => !sequence.isOpen && setIcon($("play"), engine.playing || speed.reversing ? "pause" : "play"),
});

const seek = (t: number) => {
  speed.stopReverse();
  engine.pause();
  engine.seek(t);
};
/** In/out marks (I / O), saved in project.editor: renders use only this part when set. */
const marks = (): Marks => ({ in: store.view.in, out: store.view.out });
const rangeChip = new RangeChip($<HTMLButtonElement>("rangeChip"), { marks, duration: () => engine.duration, fps: () => engine.fps, play: () => playRange() });
/** Every change of the marks goes through here: saved in project.editor (not an undo step) and drawn. */
function setMarks(m: Marks): void {
  store.setView({ in: m.in, out: m.out });
  timeline.redrawMarks();
  marksChanged();
}
/** The store does not announce the marks: whoever shows them is told here (the timeline draws its own). */
function marksChanged(): void {
  rangeChip.update();
  chat.marksChanged();
}
/** The marks a chat message goes with: the timeline's, or in Edit with AI the range that journey works on (none when it works on something else). */
const assistantMarks = (): Marks => (journeyMode?.isOpen ? (journeyMode.marks() ?? {}) : marks());
/** Plays the marked range from its start and stops on its end (Premiere's "Play In to Out"). */
function playRange(): void {
  if (sequence.isOpen || !store.project) return;
  const r = marksRange(marks(), engine.duration);
  if (!r) return showMessage(t("timeline.noRange"), "info");
  speed.stopReverse();
  engine.playRange(r.start, r.end);
}
// Footage search: the field among the timeline's tools (Ctrl+F), and the media window for a file or a moment that is not in the edit.
const mediaWindow = (assetId: string, at?: MediaWindowAt) => openMediaWindow({ store, time: () => engine.time, message: showMessage }, assetId, at);
const footageSearch = new FootageSearch({ store, seek: (t) => seek(t), openMedia: mediaWindow, message: showMessage });
// Edit with AI: made after the chat and Text mode it uses; the timeline asks for it before (see journeyState).
let journeyMode!: JourneyMode;
const stretches = new Stretches(() => timeline.render());
const timeline = new TimelineView($("timeline"), store, {
  locate: (assetId) => locate(assetId),
  time: () => engine.time,
  seek,
  editSubtitle: (i) => inspector.focusSubtitleText(i),
  timeline: () => engine.timeline,
  marks,
  setMarks,
  marksShown: (m) => rangeChip.update(m),
  pause: () => speed.stop(),
  playRange: () => playRange(),
  exportRange: () => void renderDialog.open({ part: "marks" }),
  dropRecurso: (path, category, trackId, start) => void useRecurso(store, recursosEnv, path, category as RecursoCategory, { trackId, start }),
  editTranscript: (clipId, time) => openText({ clipId, time }),
  openSequence: (clipId) => void openSequence(clipId),
  message: (text) => showMessage(text, "info"),
  reframe: (clipId) => reframeDialog(clipId),
  autoEdit: () => void openJourney(),
  // The timeline is made before the journey: until then, nothing to show.
  journeyState: (): "building" | "draft" | null => (!journeyMode ? null : journeyMode.building() ? "building" : journeyMode.hasDraft() ? "draft" : null),
  stretches: () => (engine.timeline ? stretches.places(engine.timeline.clips) : []),
  openStretch: (run) => void journeyMode.open({ stretch: run }),
  newAnimation: () => openAnimation(),
  search: footageSearch.el,
});
// ---------- the preview's own project (Text mode, S3: TextCtx.previewProject, 9.3 X10) ----------

/** While set, the preview draws `previewMap(store.project)`; saves and undo never see it. */
let previewMap: PreviewMap | null = null;
/** The caption style when the map was set: what the person changes on the project since then shows over the map. */
let previewBase: SubtitleStyle | null = null;
let previewMemo: { real: Project; map: PreviewMap; out: Project } | null = null;
/** Where a drag or a corner on the preview moves a caption: these win over the map once changed on the project. */
const PREVIEW_GEOMETRY = ["x", "y", "fontSize", "maxWidth"] as const;
/** The project the preview (engine and handles) draws: the store's, or the map of it (drawn again on every change). */
function shownProject(): Project {
  const real = store.project;
  const map = previewMap;
  if (!map || !real) return real;
  if (previewMemo?.real === real && previewMemo.map === map) return previewMemo.out;
  let out = real;
  try {
    out = map(real);
  } catch (e) {
    console.error(e);
  }
  // A drag or a corner changed the project's style meanwhile: the preview shows it, whatever the map's look says.
  const base = previewBase;
  if (out !== real && base) {
    const st = real.subtitles.style;
    const moved = PREVIEW_GEOMETRY.filter((k) => st[k] !== base[k]);
    if (moved.length) out = { ...out, subtitles: { ...out.subtitles, style: { ...out.subtitles.style, ...Object.fromEntries(moved.map((k) => [k, st[k]])) } } };
  }
  previewMemo = { real, map, out };
  return out;
}
function setPreviewProject(map: PreviewMap | null): void {
  if (map && !previewMap) previewBase = store.project?.subtitles.style ?? null;
  if (!map) previewBase = null;
  previewMap = map;
  previewMemo = null;
  if (store.project) engine.setSnapshot({ ...store.snapshot, project: shownProject() });
}

const handles = new PreviewHandles($("overlay"), engine, store, { shown: shownProject, draft: () => journeyMode?.previewHandles() ?? null });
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
  plainColor: (clipId) => {
    engine.plainColor = clipId;
  },
  lutState: (lut) => engine.grades.file(lut),
  reframe: (clipId) => reframeDialog(clipId),
  timelineNow: () => engine.timeline,
  // E4 "Open in Text": the editor on its Captions tab, at that caption.
  openInText: (index) => textMode.open({ screen: "editor", params: { tab: "captions", caption: index } }),
});
// A clip's LUT file arrived (or could not be read): the Color row shows its state.
engine.grades.onFile = () => inspector.render(true);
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
  speed.stop();
  await store.flush().catch(() => {});
  await sequence.open(clipId);
}

const locate = (assetId: string) => void locateFile(store, assetId, showMessage);
const library = new Library($("library"), store, { time: () => engine.time, message: showMessage, transcribe: (id) => transcribeAsset(id), openMedia: (id) => mediaWindow(id), multicam: (id) => openMulticamDialog({ store, message: (text, kind) => showMessage(text, kind ?? "error") }, id), locate });
// The preview's red card where the picture of a file that is not found would be.
const missingCard = new MissingCard($("viewport"), store, locate);
/** Refreshes the library's "📝" badges. */
function loadTranscripts(): void {
  api.transcripts().then(
    (list) => {
      library.setTranscribed(list.map((t) => t.assetId));
      inspector.setTranscribed(list.map((t) => t.assetId));
      text.setTranscripts(list);
      textMode.setTranscripts(list);
    },
    () => {}, // older server without transcripts
  );
}
const recursosEnv: RecursosEnv = { time: () => engine.time, duration: () => engine.duration, message: showMessage };
const recursos = new RecursosPanel($("recursos"), store, recursosEnv);
// The Sounds tab (Music | Effects); its pane keeps the id of the old Music tab (`editor.panel` in saved projects).
const music = new SoundsPanel($("musicas"), store, {
  ...recursosEnv,
  openKeys: (closed) => void openSettings(showMessage, (v) => (applySettings(v), void chat.load()), { section: "transcricao", onClose: closed }),
});
// The editor of the text (Text mode's E1 screen): the transcript as the edit. Text mode
// (web/src/ui/text-mode.ts) moves it, the preview and the assistant into its columns.
const text = new TextScreen($("script"), store, {
  time: () => engine.time,
  playing: () => engine.playing,
  seek: (t) => seek(t),
  message: showMessage,
  openSettings: (closed) => void openSettings(showMessage, undefined, { section: "transcricao", onClose: closed }),
  openJourney: () => void openJourney(),
});

/** Opens Text mode on the editor, at a clip's words or at the word said at a timeline time. */
function openText(at?: { clipId?: string; time?: number }): void {
  textMode.open({ screen: "editor", params: at ? { at } : undefined });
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
    // No video yet: the lowest track that holds nothing (a new project's own), before a new one is made.
    let trackId = video?.id ?? emptyTrack(p);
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

// Left panel tabs: Media | Resources | Sounds.
/** The left panel's tab on show. */
let leftTab = "library";
function showTab(tab: string): void {
  leftTab = tab;
  for (const b of $("leftTabs").querySelectorAll<HTMLButtonElement>("button")) b.classList.toggle("on", b.dataset.tab === tab);
  for (const id of ["library", "recursos", "musicas"]) $(id).hidden = id !== tab;
  if (store.project && !textMode.isOpen) store.setView({ panel: tab === "library" ? undefined : (tab as "recursos" | "musicas") });
  if (tab === "recursos") void recursos.load();
  if (tab === "musicas") music.show();
}
for (const b of $("leftTabs").querySelectorAll<HTMLButtonElement>("button")) b.onclick = () => showTab(b.dataset.tab!);
const chat = new ChatPanel($("chat"), {
  context: () => ({ time: engine.time, selection: store.selection, marks: assistantMarks(), activeTrack: timeline.currentTrack, sequence: sequence.chatContext, textScreen: textMode.screen ?? undefined }),
  message: showMessage,
  markedRange: () => {
    const r = marksRange(assistantMarks(), engine.duration);
    return r ? { label: `${fmtTime(r.start, engine.fps)} → ${fmtTime(r.end, engine.fps)}` } : null;
  },
  timeLabel: (time) => fmtTime(time, engine.fps),
  openSettings: (section) => void openSettings(showMessage, (v) => (applySettings(v), void chat.load()), { section }),
  // A time link in an answer: inside the open animation when it names that clip, else on the timeline.
  seekLink: (link) => {
    const p = store.project;
    if (!p) return;
    if (link.clip && sequence.isOpen && sequence.state.clipId === link.clip) return sequence.seek(linkSeconds(link, p.format.fps));
    const at = timeLinkTarget(p, link, (id) => engine.timeline?.clips.find((c) => c.clip.id === id)?.duration);
    if (at === null) return showMessage(t("chat.timeLinkGone"), "warn");
    if (sequence.isOpen) sequence.close();
    if (sequence.isOpen) return;
    seek(Math.min(at, engine.duration));
  },
  // The start screen's examples follow what the project has.
  fps: () => engine.fps,
  reveal: () => focusChat(),
  examples: (): ChatExampleContext | null => {
    const p = store.project;
    if (!p) return null;
    const ctx = autoEditContext(p, store.media, { transcribed: [], visualLogs: null }, frameSize(p));
    return chatExampleContext(ctx, { videoFiles: p.assets.filter((a) => a.type === "video").length, libraryFiles: p.assets.length, captions: p.subtitles.items.length > 0, narrationReady: autoEdit.narrationReady });
  },
});

// Auto edit: the run's card in the chat panel (the request is made in Edit with AI, the green button).
const autoEdit: AutoEditCard = new AutoEditCard(chat.slot, {
  store,
  // A follow-up of the run (its refinement chips).
  send: (text, _options, more) => chat.sendMessage(text, more),
  busy: () => chat.busy,
  inConversation: () => chat.hasAutoEdit,
  markdown,
  message: showMessage,
  openMemories: () => void openSettings(showMessage, (v) => (applySettings(v), void chat.load()), { section: "memorias" }),
});
// "Who speaks": the pieces not sure go to the assistant (or a toast says how many are left).
const reframeCheck = new ReframeCheck({
  store,
  chat,
  openChat: () => {
    if (textMode.isOpen) textMode.close();
    focusChat();
    chat.showConversation();
  },
  message: showMessage,
  redraw: () => timeline.render(),
});
chat.onBusy = (busy) => {
  autoEdit.setBusy(busy);
  reframeCheck.onBusy(busy);
};
chat.onState = () => autoEdit.conversationChanged();

/**
 * The assistant inside another screen (the Text screen): the same panel, moved
 * there on enter and back to its column on leave. Screens get it as `env.assistant`.
 */
const assistant: AssistantDock = {
  enter: (host) => void chat.dock(host, { context: "text" }),
  leave: () => void chat.dock(null),
};

// Text mode: the full-screen workspace (Timeline | Text in the top bar, T). It moves the
// editor of the text, the preview and the assistant into its columns and back.
const textMode = new TextMode({
  store,
  editor: text,
  assistant,
  playback: {
    time: () => engine.time,
    seek: (t) => seek(t),
    play: () => (speed.stopReverse(), engine.play()),
    pause: () => speed.stop(),
    toggle: () => speed.toggle(),
    playing: () => engine.playing,
  },
  message: showMessage,
  fit: () => fit(),
  timeline: { render: () => (timeline.render(), timeline.fit()) },
  changed: (open) => {
    if (store.project) store.setView({ panel: open ? "script" : leftTab === "library" ? undefined : (leftTab as "recursos" | "musicas") });
  },
  previewProject: setPreviewProject,
});

// Edit with AI (docs/AI-JOURNEY.md): the full-screen journey from a request to a built edit.
journeyMode = new JourneyMode({
  store,
  playback: {
    time: () => engine.time,
    seek: (t) => seek(t),
    play: () => (speed.stopReverse(), engine.play()),
    pause: () => speed.stop(),
    toggle: () => speed.toggle(),
    playing: () => engine.playing,
  },
  message: showMessage,
  fit: () => fit(),
  previewProject: setPreviewProject,
  dockAssistant: (host, o) => void chat.dock(host, host ? { context: "journey", ...o } : {}),
  openSettings: (section) =>
    void openSettings(showMessage, (v) => (applySettings(v), void chat.load()), { section, onClose: () => window.dispatchEvent(new Event("chriscut:settings-closed")) }),
  selection: () => (store.selection?.kind === "clip" ? [store.selection.id] : []),
  marks,
  marksChanged: () => chat.marksChanged(),
  closeText: () => {
    if (textMode.isOpen) textMode.close();
  },
  openText: (params) => textMode.open({ screen: "editor", params }),
  editText: (link) => textMode.open({ screen: "editor", ai: link }),
  changed: () => timeline.paintJourneyButton(),
  landed: (run) => void landStretch(run),
  chat: {
    newConversation: () => chat.newConversation(),
    send: (text, o) => chat.sendJourney(text, o),
    stop: () => api.chatStop().then(() => {}),
    busy: () => chat.busy,
  },
});

/** The green button (8.1): the journey, after what is waiting to be saved. */
async function openJourney(): Promise<void> {
  await store.flush().catch(() => {});
  if (textMode.isOpen) textMode.close();
  await journeyMode.open();
}

/** Back on the timeline after a build (8.4): the playhead at the stretch, its clips selected, a toast. */
async function landStretch(run: string): Promise<void> {
  const list = await api.journeyStretches().then((r) => r.stretches, () => []);
  const s = list.find((x) => x.run === run);
  stretches.refresh();
  if (!s) return;
  const place = stretches.places(engine.timeline?.clips ?? []).find((x) => x.run === run);
  if (place) void seek(place.start);
  const first = s.clips.find((id) => store.project.clips.some((c) => c.id === id));
  if (first) store.select({ kind: "clip", id: first });
  document.querySelector(".tm-toast")?.remove();
  const len = place ? place.end - place.start : s.review.stats.to;
  // Whole seconds first: 59.6 s is 1:00, never 0:60.
  const secs = Math.round(len);
  const el = document.createElement("div");
  el.className = "tm-toast";
  el.setAttribute("role", "status");
  // The shots are counted from the script (a build kept before inserts stopped counting as shots says too many).
  const shots = shotsOf(s.review.script).length || s.review.stats.beats;
  el.textContent = t("journey.toast", { n: s.n, beats: tn("journey.count.beats", shots), length: `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}` });
  $("stage").append(el);
  window.setTimeout(() => el.remove(), 6000);
}

// The chat column: open by default on wide screens; the choice is remembered.
function setChatOpen(open: boolean): void {
  document.body.classList.toggle("chat-open", open);
  localStorage.setItem("chrisCut.chatOpen", open ? "1" : "0");
  if (store.project) store.setView({ chatOpen: open });
  fit();
}
{
  const saved = localStorage.getItem("chrisCut.chatOpen");
  document.body.classList.toggle("chat-open", saved ? saved === "1" : window.innerWidth >= 1500);
}
// In Text mode the same button shows or collapses the assistant column instead.
$("chatToggle").onclick = () => (textMode.isOpen ? textMode.toggleAssistant() : setChatOpen(!document.body.classList.contains("chat-open")));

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
  fit();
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
function setTimelineHeight(px: number | undefined): void {
  if (px === undefined) {
    document.body.style.removeProperty("--tl-h");
    localStorage.removeItem("chrisCut.timelineHeight");
  } else {
    const h = clampTimelineHeight(px);
    document.body.style.setProperty("--tl-h", `${h}px`);
    localStorage.setItem("chrisCut.timelineHeight", String(h));
  }
  fit();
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
    const move = (ev: PointerEvent) => setTimelineHeight(startH + (startY - ev.clientY));
    const up = () => {
      grip.removeEventListener("pointermove", move);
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

// The chat column's left edge drags sideways, like the timeline's top line (double click:
// back to the default width). Remembered in this browser.
const CHAT_MIN = 300;
function setChatWidth(px: number | undefined): void {
  if (px === undefined) {
    document.body.style.removeProperty("--chat-open-w");
    localStorage.removeItem("chrisCut.chatWidth");
  } else {
    // The preview column keeps at least 320 px next to the side panels.
    const [left = 0, , right = 0] = getComputedStyle(document.body).gridTemplateColumns.split(" ").map(parseFloat);
    const max = Math.max(CHAT_MIN, window.innerWidth - left - right - 320);
    const w = Math.round(Math.max(CHAT_MIN, Math.min(px, max)));
    document.body.style.setProperty("--chat-open-w", `${w}px`);
    localStorage.setItem("chrisCut.chatWidth", String(w));
  }
  fit();
}
{
  const saved = Number(localStorage.getItem("chrisCut.chatWidth"));
  if (saved > 0) document.body.style.setProperty("--chat-open-w", `${Math.max(CHAT_MIN, saved)}px`);
  const grip = h("div", { class: "chat-resize", role: "separator", "aria-orientation": "vertical", "data-tip": t("main.chatResize") });
  $("chat").before(grip);
  grip.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    grip.setPointerCapture(e.pointerId);
    const startX = e.clientX;
    const startW = $("chat").getBoundingClientRect().width;
    document.body.classList.add("chat-resizing");
    const move = (ev: PointerEvent) => setChatWidth(startW + (startX - ev.clientX));
    const up = () => {
      grip.removeEventListener("pointermove", move);
      document.body.classList.remove("chat-resizing");
    };
    grip.addEventListener("pointermove", move);
    grip.addEventListener("pointerup", up, { once: true });
    grip.addEventListener("pointercancel", up, { once: true });
  });
  grip.addEventListener("dblclick", () => setChatWidth(undefined));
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

let fontsLoaded = "";
// The last caption look used, saved as a style or not (docs/TEXT-JOURNEY.md 9.1 D2).
store.on((reason) => (reason === "project" || reason === "history") && rememberCaptionStyle(store.project));
store.on((reason) => (reason === "project" || reason === "history" || reason === "media") && missingCard.update(engine.time));
store.on((reason) => {
  switch (reason) {
    case "project":
    case "transient":
      // The snapshot may carry media info for assets added outside the UI (agent, chat, recursos).
      engine.setSnapshot({ ...store.snapshot, project: shownProject() });
      timeline.render();
      inspector.render();
      if (reason === "project") library.render();
      updateHeader();
      break;
    case "selection":
      timeline.render();
      inspector.render(true);
      break;
    case "media":
      engine.setSnapshot({ ...store.snapshot, project: shownProject() });
      library.render();
      timeline.render();
      // "Improve voice" shows its state there.
      inspector.render();
      break;
    case "save":
      updateSaveState();
      break;
    case "view":
      applyView();
      break;
    case "history":
      updateHeader();
      break;
  }
  const fonts = store.snapshot?.fonts ?? [];
  if (fonts.join() !== fontsLoaded) {
    fontsLoaded = fonts.join();
    void loadProjectFonts(fonts).then(() => engine.setProject(shownProject()));
  }
});

/** Follows project.editor: on load, and when an agent (or the chat) changes it in the project file. */
function applyView(): void {
  const v = store.view;
  timeline.applyView();
  inspector.render(true);
  if (v.playhead !== undefined && Math.abs(v.playhead - engine.time) > 0.5 / engine.fps && !engine.playing) {
    speed.stopReverse();
    engine.seek(v.playhead);
  }
  const hq = v.originalWhenPaused ?? true;
  $<HTMLInputElement>("hq").checked = hq;
  engine.hqWhenPaused = hq;
  const tab = v.panel ?? "library";
  if (tab === "script") {
    if (journeyMode.isOpen) journeyMode.leave("keep");
    if (!textMode.isOpen) textMode.open();
  } else {
    if (textMode.isOpen) textMode.close();
    if ($(tab).hidden) showTab(tab);
  }
  marksChanged();
  if (v.chatOpen !== undefined && v.chatOpen !== document.body.classList.contains("chat-open")) setChatOpen(v.chatOpen);
}

/** Saves the playhead in project.editor when it stops moving. */
function savePlayhead(): void {
  if (!store.project || engine.playing || speed.reversing) return;
  const t = Math.round(engine.time * 1000) / 1000;
  store.setView({ playhead: t > 0 ? t : undefined });
}

/** The project file on disk is invalid: shown until it is fixed. */
let fileError = "";
/** Its code: "project_too_new" adds the update button to the message. */
let fileErrorCode = "";

function updateHeader(): void {
  const p = store.project;
  const nameEl = $("projectName");
  if (!nameEl.querySelector("input")) nameEl.replaceChildren(inlineIcon("video", 13), h("span", { class: "project-name-text" }, p.name ?? store.snapshot.file));
  document.title = `${p.name ?? t("main.untitled")} — ChrisCut`;
  formatMenu.update();
  if (!sequence.isOpen) $("duration").textContent = fmtTime(engine.duration, engine.fps);
  $<HTMLButtonElement>("undo").disabled = !store.canUndo;
  $<HTMLButtonElement>("redo").disabled = !store.canRedo;
  const problems = [fileError, store.snapshot.error, store.snapshot.missing.length ? t("main.missingFiles", { missing: store.snapshot.missing.map((id) => (store.snapshot.mediaErrors?.[id] ? `${fileNameOf(store.project, id)} (${store.snapshot.mediaErrors[id]})` : fileNameOf(store.project, id))).join(", ") }) : ""].filter(Boolean);
  if (problems.length) showMessage(problems.join("\n"), "error", fileError && fileErrorCode === PROJECT_TOO_NEW ? updateButton() : undefined);
  // An empty project is not a problem in the editor (the media panel already says what to do).
  const warnings = engine.timeline?.warnings.filter((w) => w !== t("timelineCore.emptyProject")) ?? [];
  if (problems.length) return;
  if (warnings.length) showMessage(warnings.join("\n"), "warn");
  else hideMessage("auto");
}

function updateSaveState(): void {
  const el = $("save");
  const s = store.saveState;
  el.className = `save ${s}`;
  el.textContent = { saved: t("main.saved"), pending: t("main.changed"), saving: t("main.saving"), error: t("main.saveError") }[s];
  el.title = s === "error" ? store.saveError : t("main.autosaveTip");
  if (s === "error") showMessage(store.saveError, "error");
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
  missingCard.update(t);
  if (!sequence.isOpen) $("time").textContent = fmtTime(t, engine.fps);
  timeline.setTime(t, engine.playing || speed.reversing);
  inspector.onTime();
  text.onTime();
  textMode.onTime(t);
  savePlayhead();
});
engine.on("state", ({ playing }) => {
  if (!sequence.isOpen) setIcon($("play"), playing || speed.reversing ? "pause" : "play");
  savePlayhead();
});
engine.on("timeline", () => {
  if (!sequence.isOpen) $("duration").textContent = fmtTime(engine.duration, engine.fps);
  // One mark alone runs to the end of the edit, which just changed.
  marksChanged();
});

// ---------- layout ----------

function fit(): void {
  const r = $("stage").getBoundingClientRect();
  engine.setDisplaySize(r.width - 24, r.height - 24);
  previewZoom.update();
}
new ResizeObserver(fit).observe($("stage"));

// ---------- controls ----------

// The transport drives the sequence while one is open.
$("play").onclick = () => (sequence.isOpen ? sequence.toggle() : speed.toggle());
$("prevFrame").onclick = () => (sequence.isOpen ? sequence.step(-1) : (speed.stopReverse(), engine.step(-1)));
$("nextFrame").onclick = () => (sequence.isOpen ? sequence.step(1) : (speed.stopReverse(), engine.step(1)));
$("toStart").onclick = () => (sequence.isOpen ? sequence.seek(0) : seek(0));
$("toEnd").onclick = () => (sequence.isOpen ? sequence.seek(Infinity) : seek(engine.duration));
// Frame markup: the frame at the playhead opens in the drawing window; the marked picture goes to the chat.
// Not inside the sequence editor (its button is hidden there).
/** Shift + H / Shift + V: flips the selected clip (not an audio clip, a locked track nor in the sequence editor). */
function flipShortcut(axis: "h" | "v"): void {
  const sel = store.selection;
  if (sequence.isOpen || !store.project || sel?.kind !== "clip") return;
  flipSelected(store, sel.id, axis);
}

function markFrame(): void {
  if (sequence.isOpen || !store.project) return;
  speed.stop();
  void chat.markFrame(engine.time);
}
$("markFrame").onclick = () => markFrame();
chat.markFrameHook = () => markFrame();
$("undo").onclick = () => store.undo();
$("redo").onclick = () => store.redo();
$<HTMLInputElement>("hq").onchange = (e) => {
  engine.hqWhenPaused = (e.target as HTMLInputElement).checked;
  store.setView({ originalWhenPaused: engine.hqWhenPaused ? undefined : false });
};
// The format: one button, presets and a custom size in its menu.
const formatMenu = new FormatMenu($("aspect"), { project: () => store.project, set: (aspect, size) => store.apply(changeFormat(store.project, aspect, size)) });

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
  setMarks(markAt(marks(), which, engine.time));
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
  const el = e.target as HTMLElement;
  // Edit with AI: its own keys (Ctrl/Cmd+Z, Ctrl/Cmd+Enter); the timeline's wait, except Space (play), "?" and T (the Text editor).
  if (journeyMode.isOpen) {
    if (journeyMode.handleKey(e)) return;
    if (el.closest(`${EDITABLE}, dialog`) || document.querySelector("dialog:modal")) return;
    if (isHelpKey(e)) {
      e.preventDefault();
      toggleShortcutsHelp();
    } else if (e.key === " " && !e.ctrlKey && !e.metaKey && !el.closest(ACTIVATABLE)) {
      e.preventDefault();
      speed.toggle();
    } else if (e.code === "KeyT" && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
      // T: the Text editor; the journey leaves with its draft kept (docs/AI-JOURNEY.md 8.5).
      e.preventDefault();
      journeyMode.leave("keep");
      textMode.open();
    }
    return;
  }
  // Text mode is worked with the keyboard (Tab, arrows, Space, Enter): a focused control keeps its keys
  // (the text's toolbar buttons too, before the text takes Enter and the arrows for its words).
  if (textMode.isOpen && textControlKey(e, el)) return;
  // Text screen focused: Delete, arrows, copy / cut / paste, find / replace and Enter act on its words.
  if (text.handleKey(e)) return;
  // A modal dialog keeps the keys even when the focus fell on the page (its pressed button went away,
  // or a native confirm closed): the editor behind it must not act, nor swallow the dialog's Esc.
  if (el.closest(`${EDITABLE}, dialog`) || document.querySelector("dialog:modal")) return;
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
  // Text mode: Esc only closes menus and popovers (they handle it themselves), never the mode; and the
  // timeline's editing keys wait for the full timeline (all tracks) to be on screen.
  if (textMode.isOpen && !textMode.fullTimeline && !textModeKey(e)) return;

  if (mod) {
    if (k === "z" && !e.shiftKey) store.undo();
    else if (k === "y" || (k === "z" && e.shiftKey)) store.redo();
    else if (code === "KeyK") timeline.splitAtPlayhead(e.shiftKey);
    else if (keyD && e.shiftKey) timeline.duplicateSelected();
    else if (keyD) timeline.dissolveShortcut();
    else if (code === "KeyA") timeline.selectAll();
    else if (code === "KeyC") timeline.copySelected();
    else if (code === "KeyX" && e.shiftKey) setMarks({});
    else if (code === "KeyX") timeline.cutSelected();
    else if (code === "KeyV") timeline.paste();
    else if (code === "KeyS") void store.flush();
    else if (code === "KeyM" && e.shiftKey) void renderDialog.quickDraft();
    else if (code === "KeyM") void renderDialog.open();
    else if (code === "KeyF" && !e.shiftKey) footageSearch.open();
    else if (e.key === ".") focusChat();
    else if (e.key === " " && e.shiftKey) playRange();
    else return;
  } else if (e.altKey) {
    if (e.key === "ArrowLeft") timeline.nudgeSelected(-frames);
    else if (e.key === "ArrowRight") timeline.nudgeSelected(frames);
    else if (code === "KeyK") toggleKeyframesAtPlayhead();
    else return;
  } else if (e.key === " ") {
    speed.toggle();
  } else if (code === "KeyL") speed.step(1);
  else if (code === "KeyJ") speed.step(-1);
  else if (code === "KeyK") speed.stop();
  else if (e.key === "ArrowLeft") {
    speed.stopReverse();
    engine.step(-frames);
  } else if (e.key === "ArrowRight") {
    speed.stopReverse();
    engine.step(frames);
  } else if (e.key === "ArrowUp") timeline.goToEdit(-1);
  else if (e.key === "ArrowDown") timeline.goToEdit(1);
  else if (e.key === "Home") seek(0);
  else if (e.key === "End") seek(engine.duration);
  else if (code === "KeyH" && e.shiftKey) flipShortcut("h");
  // Before the plain V (the select tool), which would also take Shift + V.
  else if (code === "KeyV" && e.shiftKey) flipShortcut("v");
  else if (code === "KeyF" && e.shiftKey) void timeline.freezeAtPlayhead();
  else if (code === "KeyI" && e.shiftKey) marks().in !== undefined && seek(marks().in!);
  else if (code === "KeyO" && e.shiftKey) marks().out !== undefined && seek(marks().out!);
  else if (code === "KeyI") setMark("in");
  else if (code === "KeyO") setMark("out");
  else if (code === "KeyV") timeline.setTool("select");
  else if (code === "KeyC") timeline.setTool("razor");
  else if (code === "KeyS") timeline.toggleMagnet();
  else if (code === "KeyT") textMode.toggle();
  else if (code === "KeyP" && !e.shiftKey) markFrame();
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
// Desktop app menu (File › Settings, Help › Shortcuts, Help › About). Render, Export project and
// Drive import belong to the Timeline mode (spec 3.2): from Text mode they switch to the Timeline first.
// Settings, About and Shortcuts are dialogs and open over either mode.
desktop?.onMenu((cmd) => {
  if ((cmd === "render" || cmd === "export-project" || cmd === "drive-import") && textMode.isOpen) textMode.close();
  if (cmd === "settings") $("settings").click();
  else if (cmd === "about") $("about").click();
  else if (cmd === "export-project") void exportDialog.open();
  else if (cmd === "render") void renderDialog.open();
  else if (cmd === "drive-import") $("driveImport").click();
  else if (cmd === "shortcuts") toggleShortcutsHelp();
});

/** The keys Text mode takes while the full timeline is hidden: playback, undo, save, help, the assistant and T. */
function textModeKey(e: KeyboardEvent): boolean {
  const mod = e.ctrlKey || e.metaKey;
  if (mod) return !e.altKey && ["KeyZ", "KeyY", "KeyS"].includes(e.code) || e.key === ".";
  if (e.altKey) return false;
  return [" ", "ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key) || ["KeyJ", "KeyK", "KeyL", "KeyT", "KeyP"].includes(e.code);
}

/** The element that got the focus from a pointer press (a click), until the focus moves again. */
let pointerFocused: Element | null = null;
let pointerIsDown = false;
document.addEventListener("pointerdown", () => (pointerIsDown = true), true);
for (const ev of ["pointerup", "pointercancel"]) document.addEventListener(ev, () => (pointerIsDown = false), true);
window.addEventListener("blur", () => (pointerIsDown = false));
document.addEventListener("focusin", (e) => (pointerFocused = pointerIsDown ? (e.target as Element) : null), true);
/** Controls that Space and Enter activate (a click), as the browser and the ARIA roles define them. */
const ACTIVATABLE = "button, a[href], summary, label, input[type=checkbox], input[type=radio], [role=button], [role=switch], [role=radio], [role=checkbox], [role=tab], [role=menuitem], [role=option]";
/**
 * Text mode: the keys a focused control takes for itself. Space and Enter press the focused
 * button, switch or radio (Space plays from the text, the page, the transport or a control
 * clicked with the mouse), and the arrows move between the radios of a radio group instead of
 * stepping frames. True when the key belongs to the control (the window's shortcuts leave it alone).
 */
function textControlKey(e: KeyboardEvent, el: HTMLElement): boolean {
  if (e.ctrlKey || e.metaKey || e.altKey) return false;
  // The transport and the full timeline keep the Timeline's keys.
  if (el.closest(".transport, #timeline")) return false;
  // A control that handles its own keys (S2's level cards) already did.
  if ((e.key === " " || e.key === "Enter") && e.defaultPrevented && el.closest(ACTIVATABLE)) return true;
  if (e.key === "Enter") return !!el.closest(ACTIVATABLE);
  // Space presses a control reached with the keyboard; one that only kept the focus after a
  // mouse click lets Space play, as everywhere else.
  if (e.key === " ") return !!el.closest(ACTIVATABLE) && el !== pointerFocused;
  if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) return false;
  const group = el.closest<HTMLElement>("[role=radiogroup]");
  if (!group) return false;
  // A group that moves its own selection (S2's level cards) already did.
  if (e.defaultPrevented) return true;
  const radio = el.closest<HTMLElement>("[role=radio]");
  const radios = [...group.querySelectorAll<HTMLElement>("[role=radio]")].filter((r) => !(r as HTMLButtonElement).disabled && r.getAttribute("aria-disabled") !== "true");
  const i = radio ? radios.indexOf(radio) : -1;
  if (i < 0 || radios.length < 2) return true;
  e.preventDefault();
  const next = radios[(i + (e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : -1) + radios.length) % radios.length];
  next.click();
  // The group may draw its radios again on a change: focus the one now at that place.
  const at = radios.indexOf(next);
  const now = [...group.querySelectorAll<HTMLElement>("[role=radio]")].filter((r) => !(r as HTMLButtonElement).disabled);
  (next.isConnected ? next : now[at])?.focus();
  return true;
}

function focusChat(): void {
  // Text mode: the assistant column opens.
  if (textMode.isOpen && !textMode.assistantIsOpen) textMode.setAssistantOpen(true);
  // Docked in another screen: it is already there, not in the column.
  if (chat.where === "timeline" && !document.body.classList.contains("chat-open")) setChatOpen(true);
  chat.focus();
}
// "Ask the AI" buttons elsewhere (the caption animation cards): the chat with a prompt to complete.
setAskAssistant((text) => {
  focusChat();
  chat.prefill(text);
});

// "Create animation" (the timeline's toolbar, next to auto edit): a new conversation in the assistant,
// with what an animation is and the guide's options to mark, in the Timeline mode's chat.
function openAnimation(): void {
  if (textMode.isOpen) textMode.close();
  focusChat();
  void chat.newAnimation();
}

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
  const lines = list.map((j) => `${j.label} — ${j.status === "queued" ? t("main.prepQueued") : [`${Math.round(j.progress * 100)}%`, leftText(j.left)].filter(Boolean).join(" · ")}`);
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
    job.type === "transcribe" || job.type === "export" ? (job.stage ?? "") : job.stage === "proxies" ? t("main.stagePreparingProxies") : job.type === "proxy" || job.type === "voice" || job.type === "speech" || job.type === "cutout" || job.type === "reframe" || job.type === "reverse" || job.type === "multicam" ? "" : "render";
  el.className = `job ${job.status}`;
  el.dataset.type = job.type;
  const title =
    job.type === "proxy" ? t("main.jobProxy", { label: job.label }) : job.type === "voice" ? t("voice.job", { label: job.label }) : job.type === "speech" ? t("ducking.job", { label: job.label }) : job.type === "cutout" ? t("cutout.job", { label: job.label }) : job.type === "reverse" ? t("main.jobReverse", { label: job.label }) : job.type === "reframe" ? t("reframe.job", { label: job.label }) : job.type === "multicam" ? t("multicam.job", { label: job.label }) : job.type === "transcribe" ? t("main.jobTranscribe", { label: job.label }) : job.type === "export" ? t("main.jobExport", { label: job.label }) : job.label === "render (draft)" ? t("main.jobDraft") : t("main.jobFinal");
  let body = "";
  if (job.status === "done" && job.type === "render") {
    const out = (job.result as { output?: string })?.output ?? "";
    body = `<div>${t("main.ready")} <a href="${api.outputUrl(job.id)}" target="_blank">${t("main.openVideo")}</a></div><div class="path" title="${escapeHtml(out)}">${escapeHtml(out.split(/[\\/]/).pop() ?? "")}</div>`;
  } else if (job.status === "error") {
    body = `<div>${escapeHtml(job.error ?? t("main.error"))}</div>`;
  } else if (job.status === "running" || job.status === "queued") {
    const left = job.status === "running" ? leftText(job.left) : "";
    body = `<div class="bar-line"><div class="bar-bg"><div class="bar-fg" style="width:${pct}%"></div></div>${left ? `<span class="left">${escapeHtml(left)}</span>` : ""}</div>`;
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
  const background = job.type === "proxy" || job.type === "transcribe" || job.type === "voice" || job.type === "speech" || job.type === "cutout" || job.type === "reframe" || job.type === "reverse" || job.type === "multicam";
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

/**
 * A change the assistant made to an animation's files (one per folder and turn): one step of the
 * same undo history, so Ctrl+Z goes back to the version before the last change asked for. The
 * server writes the folder back only when it is still as that step left it (else the step goes).
 */
function pushAnimationVersion(v: { id: string; folder: string; label: string }): void {
  const name = v.folder.split("/").pop() || v.folder;
  const run = (to: "before" | "after") => async (): Promise<boolean> => {
    try {
      await api.restoreAnimationVersion(v.id, to);
      return true;
    } catch {
      showMessage(t("animVersion.cannot", { name }), "warn");
      return false;
    }
  };
  store.pushExternal({ external: true, label: t("animVersion.label", { name }), undo: run("before"), redo: run("after") });
}

// One mark for the work the app does on its own (the footage index, the automatic visual log), next to the preview copies mark.
const backgroundMark = new BackgroundMark({ message: showMessage });
$("prep").after(backgroundMark.el);
// A newer version of the app (desktop): its mark, its card and "What's new" (docs/PLAN-AUTO-UPDATE.md).
const appUpdateMark = new AppUpdateMark({ message: showMessage });
backgroundMark.el.after(appUpdateMark.el);

// ---------- boot ----------

/** The events socket was up at least once (a later drop is reported). */
let wasConnected = false;
connectEvents(
  (ev) => {
    if (ev.type === "project" && ev.reason !== "hello" && store.project) store.receive(ev.snapshot);
    else if (ev.type === "job") {
      showJob(ev.job);
      reframeCheck.onJob(ev.job);
      text.onJob(ev.job);
      exportDialog.onJob(ev.job);
      renderDialog.onJob(ev.job);
    } else if (ev.type === "transcript" && !ev.partial) {
      loadTranscripts();
      text.onTranscript(ev.assetId);
    }
    else if (ev.type === "chat") chat.onEvent(ev.event);
    else if (ev.type === "animation-version") pushAnimationVersion(ev.version);
    else if (ev.type === "auto-edit") {
      autoEdit.onRun(ev.run);
      stretches.refresh();
    }
    else if (ev.type === "recursos" && !$("recursos").hidden) void recursos.load();
    else if (ev.type === "agent") {
      chat.onAgent(ev.status);
      agentsClaudeStatus(ev.status);
    } else if (ev.type === "agents") {
      agentsChanged();
      void chat.onAgents();
    } else if (ev.type === "memory") settingsMemoryChanged();
    else if (ev.type === "drive") notifyDrive();
    else if (ev.type === "loudness") inspector.levelProgress(ev.progress);
    else if (ev.type === "error") showMessage(ev.message, "error");
    else if (ev.type === "file-error") {
      fileError = ev.message ? t("main.fileError", { message: ev.message }) : "";
      fileErrorCode = (ev.message && ev.code) || "";
      updateHeader();
    }
    // The screen on show in Text mode gets every event (transcripts, jobs, the AI jobs' progress).
    textMode.onEvent(ev);
    // And the journey's screen.
    journeyMode.onEvent(ev);
    if (ev.type === "auto-edit") timeline.paintJourneyButton();
    // The library's visual log marks follow the snapshot (no list rebuild).
    if (ev.type === "project" && store.project) library.syncVisualLog();
    backgroundMark.onEvent(ev);
    appUpdateMark.onEvent(ev);
    footageSearch.onEvent(ev);
  },
  (on) => {
    // Nothing to show while connected: only a lost connection is news.
    const status = $("status");
    status.hidden = on;
    status.innerHTML = on ? "" : `<span class="dot"></span>${t("main.disconnected")}`;
    if (!on && wasConnected) showMessage(t("main.disconnected"), "error");
    // Back again: the notice of the lost connection would be stale (any other message stays).
    if (on && !$("message").hidden && $("message").querySelector(".message-text")?.textContent === t("main.disconnected")) hideMessage("user");
    wasConnected = on;
    if (on) {
      void chat.load();
      void autoEdit.load();
      void backgroundMark.load();
      void appUpdateMark.load();
      loadTranscripts();
    }
  },
);

const booted = api.project().then(async (s) => {
  if (s.fonts?.length) {
    fontsLoaded = s.fonts.join();
    await loadProjectFonts(s.fonts);
  }
  engine.setSnapshot(s);
  store.receive(s);
  fit();
  stretches.refresh();
  timeline.paintJourneyButton();
  // A new project made in the desktop app opens in the journey (8.3).
  const q = new URLSearchParams(location.search);
  if (q.get("journey") === "new") {
    q.delete("journey");
    history.replaceState(null, "", `${location.pathname}${q.size ? `?${q}` : ""}${location.hash}`);
    if (!store.project.clips.length) void journeyMode.open({ newVideo: true });
  }
});
booted.catch((e: Error) => showMessage(t("main.loadError", { message: e.message }), "error"));
window.addEventListener("beforeunload", (e) => {
  if (store.saveState === "pending" || store.saveState === "saving") {
    void store.flush();
    // Only an edit is worth the "leave page?" question, not the playhead or the zoom.
    if (store.unsavedEdits) e.preventDefault();
  }
});

/** Auto reframe: the person-choice dialog of a clip (timeline menu; `initial` when reopened with the clip's settings). */
function reframeDialog(clipId: string, initial?: Partial<ReframeSettings>): void {
  openReframeDialog({ store, time: () => engine.time, message: (text, kind) => showMessage(text, kind ?? "error") }, clipId, initial);
}

// Automation hook for agents and tests (Playwright): window.chrisCut.
declare global {
  interface Window {
    chrisCut: {
      engine: PreviewEngine;
      store: EditorStore;
      booted: Promise<void>;
      sequence: SequenceEditor;
      text: TextScreen;
      textMode: TextMode;
      journey: JourneyMode;
      chat: ChatPanel;
      assistant: AssistantDock;
      /** A job event as the events socket delivers it (the job cards). */
      showJob: (job: JobSummary) => void;
      seek: (t: number) => Promise<void>;
      state: () => { time: number; duration: number; playing: boolean; rate: number; clips: number; saveState: string; selection: unknown };
      reframe: (clipId: string, initial?: Partial<ReframeSettings>) => void;
    };
  }
}
window.chrisCut = {
  engine,
  store,
  booted,
  sequence,
  text,
  textMode,
  journey: journeyMode,
  chat,
  assistant,
  showJob,
  seek: async (t) => {
    await booted;
    speed.stop();
    engine.seek(t);
    await engine.ready();
  },
  state: () => ({
    time: engine.time,
    duration: engine.duration,
    playing: engine.playing,
    rate: speed.value,
    clips: engine.timeline?.clips.length ?? 0,
    saveState: store.saveState,
    selection: store.selection,
  }),
  reframe: reframeDialog,
};
