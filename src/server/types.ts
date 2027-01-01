/** Shapes exchanged between the server and the browser UI. No Node imports. */
import type { CompositionSound } from "../core/composition-audio.js";
import type { VariableDecl } from "../core/hf-variables.js";
import type { Project } from "../schema/project.js";
import type { TextScreenId } from "../core/text-journey.js";
import type { CutSuggestion } from "../core/transcript.js";
import type { AutoEditOptions, AutoEditRun } from "../core/auto-edit.js";
import type { GuidePicks } from "../core/anim-guide.js";
import type { FrameMarksInput } from "../core/markup-block.js";
import type { AppUpdateView } from "../core/app-update.js";

export interface MediaSummary {
  kind: "video" | "image" | "audio";
  duration: number;
  width: number;
  height: number;
  fps: number;
  hasAudio: boolean;
  hdr: boolean;
  proxyReady: boolean;
  /** Base URL; add ?variant=proxy|original. */
  url: string;
  /** Plays with transparency (HyperFrames animation). */
  alpha?: boolean;
  /**
   * HyperFrames animation. status: "ready" = the WebM of the current version
   * exists (the preview prefers it); "pending" = waiting for the editor to be
   * idle; "rendering" = being rendered now; "error" = this version failed.
   * `key` is the fingerprint of the folder, `live` the composition served for
   * the live preview (same origin).
   */
  hyperframes?: {
    status: "ready" | "pending" | "rendering" | "error";
    error?: string;
    key?: string;
    live?: string;
    /** Variables the composition declares (each clip may give its own values: `clip.variables`). */
    variables?: VariableDecl[];
    /** Remotion: the code no longer compiles (why); the clip keeps the last version that did. */
    codeError?: string;
  };
  /** HyperFrames animation: the sounds inside it (`url` serves each file), played by the preview's mixer. */
  sounds?: CompositionSound[];
}

export interface TimelineSummary {
  width: number;
  height: number;
  fps: number;
  duration: number;
  warnings: string[];
  clips: { id: string; layer: number; start: number; end: number }[];
}

export interface ProjectSnapshot {
  /**
   * Grows with every snapshot the server makes (and across restarts). A save's answer can reach the page after a
   * newer event: the page keeps the state of the files (media, renders, jobs) of the snapshot with the higher number.
   */
  seq?: number;
  file: string;
  project: Project;
  media: Record<string, MediaSummary>;
  missing: string[];
  /** Why a missing asset could not be read (Remotion not installed, an error in the animation's code…). */
  mediaErrors?: Record<string, string>;
  timeline: TimelineSummary | null;
  error?: string;
  /** "Improve voice": state of each clip with `audio.voice` (clip id → state). */
  voice?: Record<string, VoiceStatus>;
  /** Automatic ducking: where people speak in each file that speaks (asset id → [start, end] source seconds). */
  speech?: Record<string, [number, number][]>;
  /** Files whose speech is still being found (the ducking follows when it is ready). */
  speechPending?: string[];
  /** "Remove background": state of each clip with `cutout` (clip id → state). */
  cutout?: Record<string, CutoutStatus>;
  /** Clips played in reverse: the reversed preview copy of the stretch each one plays (clip id → state). */
  reversed?: Record<string, ReversedStatus>;
  /** Auto reframe: state of each clip being analysed, analysed (with `reframe`) or whose analysis failed (clip id → state). */
  reframe?: Record<string, ReframeStatus>;
  /** Visual log: state of each file with a log, being logged or whose log failed (asset id → state; files with nothing to say are left out). */
  visualLog?: Record<string, VisualLogStatus>;
  /** Footage search: the index of each file that is waiting, being indexed, indexed or failed (asset id → state). */
  footage?: Record<string, FootageFileStatus>;
  /** The search by meaning's index of each transcribed file, by asset id (absent when there is nothing to say). */
  meaning?: Record<string, MeaningFileStatus>;
  /** The text on screen of each file that is waiting, being read, read or failed (asset id → state). */
  screenText?: Record<string, ScreenTextFileStatus>;
  /**
   * The custom caption animation in use (subtitles.style.animation "custom"):
   * its code, checked by the server (the preview runs it only inside the
   * captions page), or why it cannot be used (the captions show as still text).
   */
  captionAnimation?: { path?: string; code?: string; error?: string };
}

/**
 * A clip's background removal: `ready` plays `url` (the picture with its
 * mask as alpha, starting at `start` seconds of the source) instead of the
 * proxy; while `working` or after an `error` the clip shows its whole picture.
 */
/**
 * A clip's auto reframe: `working` while its analysis runs; `ready` when the
 * clip has `reframe` and its analysed track is cached (`track`: the URL of the
 * `ReframeTrack` JSON, from which the interface works the keyframes out again
 * when the smoothness or framing change); `error` until it is retried or
 * cleared.
 */
export type ReframeStatus = { state: "ready"; track: string } | { state: "working"; progress: number } | { state: "error"; error: string };

/**
 * The result of a "Who speaks" reframe job (`follow: "speaker"`): the clip was
 * cut at every change of speaker. `pieces`: the clip ids, in timeline order
 * (the first one is the clip the job was started on); `unsure`: those whose
 * person was not clear (they carry `reframe.unsure`). `by: "assistant"` when
 * the assistant started it (the interface then sends no check of its own).
 */
export interface ReframeSpeakerResult {
  track: string;
  pieces: string[];
  unsure: string[];
  by?: "assistant";
}

/**
 * Automatic multicamera (src/server/multicam.ts): what the analysis of a choice
 * of files found. `files`: where each one falls on the sound file's clock
 * (`offset`, s; `sure`: false when it could not be lined up reliably).
 * `people`: who speaks, most speech first (`speaker`: the id a camera's
 * `shows` takes). `suggestion`: the role proposed for each camera, from the
 * mouths seen in it ("mouths") or from a set stored in the project ("stored").
 */
export interface MulticamAnalysis {
  sound: string;
  /** The file whose transcript says who speaks (absent: none does). */
  who?: string;
  files: { asset: string; kind: "video" | "audio"; duration: number; offset: number; drift?: number; score: number; margin: number; overlap: number; sure: boolean }[];
  people: { speaker: string; name: string; seconds: number }[];
  /** One of the files has a transcript (with or without speakers). */
  transcribed: boolean;
  suggestion: Record<string, { shows?: string; wide?: true }>;
  proposed: "mouths" | "stored" | "none";
  /** The two models that read the mouths are downloaded. */
  models: boolean;
}

/**
 * What the multicam edit did. `mode` "cut": shots by who speaks; "stack": the
 * cameras only lined up, each on its own track (`why`: no transcript, one
 * without speakers, or no camera was given a person). `left`: files not used.
 */
export interface MulticamReport {
  mode: "cut" | "stack";
  why?: "no-transcript" | "no-speakers" | "no-roles";
  set: string;
  clips: string[];
  cuts: number;
  seconds: Record<string, number>;
  unsure: number;
  empty: number;
  skipped: string[];
  placed: boolean;
  left: { asset: string; why: "unsure" | "no-role" }[];
  /** Timeline seconds worth looking at. */
  check: number[];
}

/**
 * A file's visual log (src/core/visual-log.ts): `queued` and `running` while the
 * app makes it (`progress` 0–1), `ready` when every scene is described (`scenes`:
 * how many), `error` (why) until it is asked for again.
 */
export interface VisualLogStatus {
  state: "queued" | "running" | "ready" | "error";
  progress?: number;
  scenes?: number;
  error?: string;
}

/**
 * The reversed preview copy of a video (src/server/reversed.ts): `ready` plays `url`, whose
 * time `duration − p` shows source time p; until then a reversed clip shows the proxy still.
 */
/**
 * A clip's reversed preview copy. `ready` plays `url`, which holds the source seconds
 * [from, to] last first: source time p is at element time `mirror` − p. With `more` a wider
 * copy is being made (its progress): the clip plays more than this one covers.
 */
export type ReversedStatus =
  | { state: "ready"; url: string; mirror: number; from: number; to: number; more?: number }
  | { state: "working"; progress: number }
  | { state: "error"; error: string };

export type CutoutStatus = { state: "ready"; url: string; start: number } | { state: "working"; progress: number } | { state: "error"; error: string };

/**
 * A clip's cleaned sound ("Improve voice"): `ready` plays `url` (a file that
 * starts at `start` seconds of the source); while `working` or after an
 * `error` the clip plays its original sound.
 */
export type VoiceStatus =
  | { state: "ready"; url: string; start: number }
  | { state: "working"; progress: number; engine: "local" | "elevenlabs" }
  | { state: "error"; error: string; engine: "local" | "elevenlabs" };

export interface JobSummary {
  id: string;
  type: "proxy" | "render" | "transcribe" | "export" | "drive" | "voice" | "speech" | "cutout" | "reframe" | "visual-log" | "footage" | "narration" | "envelope" | "reverse" | "multicam";
  label: string;
  status: "queued" | "running" | "done" | "error" | "canceled";
  progress: number;
  stage?: string;
  result?: unknown;
  error?: string;
  /** A machine-readable reason, when the error has one ("project_too_new": the project needs a newer ChrisCut). */
  errorCode?: string;
  createdAt: number;
  finishedAt?: number;
  /** Asset the job works on (transcribe jobs), to match a running job to its video after a reload. */
  assetId?: string;
  /** Background work shown elsewhere (an animation's render when idle shows on its clip): no notice unless it fails. */
  quiet?: boolean;
  /** Seconds left, by how fast the progress has moved lately (jobs.ts `timeLeft`); absent until that can be told. */
  left?: number;
}

// ---------------------------------------------------------------- recursos (reusable assets)

export type RecursoCategory = "transicoes" | "logos" | "vinhetas" | "musicas" | "efeitos";

export interface RecursoItem {
  category: RecursoCategory;
  /** Path relative to the recursos folder, with "/" (e.g. "Músicas/Sneaky Snitch.mp3"). */
  path: string;
  name: string;
  kind: "video" | "image" | "audio" | null;
  size: number;
  duration?: number;
  width?: number;
  height?: number;
  /** Text to put in the video credits (CC BY etc.). */
  credit?: string;
  license?: string;
  source?: string;
  /** Catalog track id, for downloaded music. */
  catalogId?: string;
  /** Asset id when the file is already in the open project. */
  assetId?: string;
}

export interface RecursosState {
  dir: string;
  categories: { id: RecursoCategory; label: string; folder: string; hint: string; items: RecursoItem[] }[];
}

// ---------------------------------------------------------------- music catalog

export type CatalogProvider = "incompetech" | "openverse";

export interface CatalogTrack {
  id: string;
  provider: CatalogProvider;
  title: string;
  artist: string;
  /** Seconds. */
  duration: number;
  genres: string[];
  moods: string[];
  bpm?: number;
  description?: string;
  instruments?: string;
  license: string;
  licenseUrl: string;
  /** False for NonCommercial licenses. */
  commercial: boolean;
  credit: string;
  source: string;
  /** Path in the recursos folder when already downloaded. */
  downloaded?: string;
}

export interface CatalogQuery {
  provider: CatalogProvider;
  /** "effects": sound effects (Openverse only) instead of music. */
  kind?: "music" | "effects";
  q?: string;
  genre?: string;
  mood?: string;
  /** "short" < 1 min, "medium" 1–3 min, "long" > 3 min. */
  length?: "short" | "medium" | "long";
  commercial?: boolean;
  sort?: "relevance" | "newest" | "title" | "duration";
  page?: number;
}

export interface CatalogResult {
  provider: CatalogProvider;
  total: number;
  page: number;
  pages: number;
  tracks: CatalogTrack[];
  /** Filter options (with counts) for the provider. */
  genres: { id: string; label: string; count?: number }[];
  moods: { id: string; label: string; count?: number }[];
}

// ---------------------------------------------------------------- chat

/** One entry of the chat as the UI shows it. */
export type ChatItem =
  | {
      kind: "user";
      text: string;
      at: number;
      /** Files the person attached (paths relative to the project folder). */
      files?: string[];
      /** An auto edit request: the options the person marked on the card (the model got them as the `<auto-edit>` block). */
      autoEdit?: AutoEditOptions;
      /** A "Who speaks" check: the pieces (clip ids) the model got in the `<speaker-check>` block. */
      speakerCheck?: { clips: string[] };
      /** Options of the animation guide marked for this message (core/anim-guide.ts). */
      guide?: GuidePicks;
      /** Pictures the person drew on (frame markup): the marked file, the frame's time, how many marks (docs/PLAN-FRAME-MARKUP.md). */
      frameMarks?: { file: string; time?: number; count: number }[];
      /** An Edit with AI build (the model got the `<journey-plan>` block): the plan's id and the script's title. */
      journey?: { plan: string; title: string };
      /** The marked range the message went with (I / O), when there was one. */
      range?: { in?: number; out?: number };
      /** Said in Edit with AI's own screens (the request, a change asked), not to the model: "new" until the model is told on its next turn. */
      outside?: "new" | "told";
    }
  | { kind: "assistant"; text: string; outside?: "new" | "told" }
  | { kind: "thinking"; text: string }
  | { kind: "tool"; name: string; summary: string; status: "running" | "ok" | "error"; /** The whole command or path, when the summary cut it short. */ call?: string; detail?: string; image?: string }
  /** A sound for the person to hear in the chat (a narration just generated, a voice's sample): `src` is a URL of this server. */
  | { kind: "audio"; src: string; label: string }
  /** A memory the assistant saved, changed, removed or applied (src/server/memory-tools.ts). */
  | { kind: "memory"; action: "saved" | "updated" | "removed"; scope: "global" | "project"; id: string; text: string; memoryKind?: string; undone?: boolean }
  | { kind: "memory"; action: "applied"; items: { scope: "global" | "project"; id: string; text: string }[] }
  | { kind: "error"; text: string }
  /** The agent wants to delete files or change something outside the project: the user allows or denies. */
  | { kind: "permission"; id: string; summary: string; status: "pending" | "allowed" | "denied" }
  /** The agent asks the user to choose (Claude's AskUserQuestion): the turn waits for the answer. */
  | { kind: "question"; id: string; questions: ChatQuestion[]; status: "pending" | "answered" | "skipped"; answers?: Record<string, string> }
  /** Summary of an earlier conversation this one continues (another assistant or project); goes to the assistant with the first message. */
  | { kind: "summary"; from: string; project?: string; goal: string; done: string[]; recent: { who: "user" | "assistant"; text: string }[] };

/** One question of an AskUserQuestion card. */
export interface ChatQuestion {
  question: string;
  header?: string;
  options: { label: string; description?: string }[];
  multiSelect?: boolean;
}

/** One saved conversation, for the history list. */
export interface ChatSessionInfo {
  id: string;
  title: string;
  /** Assistant the conversation is with now. */
  agent: AgentId;
  /** Every assistant that took part. */
  agents: AgentId[];
  updated: number;
  /** Messages the person sent. */
  messages: number;
  /** The open conversation of this project. */
  current: boolean;
  /** Project the conversation belongs to. */
  project: { dir: string; name: string; here: boolean };
}

export interface ChatModelOption {
  id: string;
  label: string;
  note: string;
}

export type ChatEffort = "low" | "medium" | "high" | "xhigh" | "max";

export interface ChatState {
  /** The last event it already holds (`ChatEvent.seq`). */
  seq?: number;
  items: ChatItem[];
  busy: boolean;
  model: string;
  effort: ChatEffort;
  models: ChatModelOption[];
  efforts: { id: ChatEffort; label: string }[];
  /** Assistant of the conversation (claude, codex, gemini, opencode). */
  agent: AgentId;
  /** Assistants the user can pick (ready: installed and signed in). */
  agents: { id: AgentId; name: string; vendor: string; ready: boolean }[];
}

/** What the UI tells the model about the editor with each message. */
export interface ChatContext {
  time?: number;
  selection?: unknown;
  marks?: { in?: number; out?: number };
  /** Track the user is working on in the timeline (highlighted), if any. */
  activeTrack?: string | null;
  /** The animation open in the sequence editor (double click on its clip), if any. */
  sequence?: ChatSequenceContext;
  /** The screen the assistant is docked in: "text" = the Text screen (transcript, script and captions); absent = the timeline. */
  screen?: ChatScreen;
  /** In Text mode: which screen of the Text workspace the person is on (docs/TEXT-JOURNEY.md, 6.6). */
  textScreen?: TextScreenId;
  /** Options of the animation guide marked for this message (core/anim-guide.ts): hints for a new animation. */
  guide?: GuidePicks;
  /** Pictures of this message the person drew on (frame markup; at most 8): the marked file, its clean original, the frame's time, the picture's size and the marks. */
  frameMarks?: FrameMarksInput[];
}

/** Where the assistant panel is: the timeline (its usual column) or the Text screen. */
/** Where the assistant panel is: the timeline's column, the Text screen, or the Edit with AI drawer. */
export type ChatScreen = "timeline" | "text" | "journey";

/** The open sequence, for "this element" / "here" requests inside an animation (HyperFrames or Remotion alike). */
export interface ChatSequenceContext {
  clipId: string | null;
  assetId: string;
  engine: "hyperframes" | "remotion";
  /** The composition's main file (HTML, or the Remotion entry). */
  file: string;
  /** Sequence playhead: composition seconds, and the frame at the composition's fps. */
  time: number;
  frame: number;
  fps: number;
  /** The element selected in the sequence. */
  element?: {
    id: string;
    label?: string;
    tag: string;
    start: number;
    duration: number | null;
    text?: string;
    /** Remotion: where its JSX is. */
    code?: { file: string; line: number; column: number };
    /** A keyframe selected on it (composition seconds). */
    keyframe?: number;
    /** Why it cannot be edited in the sequence, when locked. */
    readOnly?: string;
  };
}

/** `seq` counts one by one: with the state's own it says which events a conversation already holds, and shows a lost one. */
export type ChatEvent = { seq?: number } & (
  | { op: "state"; state: ChatState }
  | { op: "set"; index: number; item: ChatItem }
  | { op: "append"; index: number; text: string }
  | { op: "busy"; busy: boolean }
);

/** Claude Code sign-in (Settings). */
export interface AgentStatus {
  loggedIn: boolean;
  authMethod?: string;
  email?: string;
  subscriptionType?: string;
  error?: string;
  agentAuth: "subscription" | "apiKey";
  login: { state: "idle" } | { state: "waiting"; url?: string } | { state: "done" } | { state: "error"; message: string };
}

export interface MemoryView {
  global: string;
  project: string;
  globalFile: string;
  projectFile: string;
}

/** The background lane (server/background-lane.ts): what runs, what waits and why it holds. */
export interface BackgroundState {
  /** Why it holds now: the person paused it, the computer is on battery, or the person's own jobs run. Null: free. */
  hold: "user" | "battery" | "busy" | null;
  paused: boolean;
  running: { key: string; kind: string; label: string; progress: number } | null;
  queued: number;
}

/** One kind of thing kept in the project's `.chris-cache` (server/cache-usage.ts). */
export interface CacheKindUsage {
  /** "proxies", "animations", "transcripts", "speech", "voice", "voiceIsolator", "cutout", "reversed", "reframe", "tts", "waveforms", "envelope", "captions", "temp", "other". */
  id: string;
  bytes: number;
  files: number;
  /** Cost money or long work to make: only cleaned when named, and the interface asks first. */
  costly?: true;
  /** A job is writing here now: a clean leaves it alone. */
  busy?: true;
}

/** GET /api/cache: the size of the open project's cache, by kind (every kind, empty ones too). */
export interface CacheUsage {
  dir: string;
  bytes: number;
  kinds: CacheKindUsage[];
}

/** POST /api/cache/clean {kinds?, all?}: what was freed, what was left alone and why, and the sizes after it. */
export interface CacheCleanResult {
  cleaned: { id: string; bytes: number }[];
  skipped: { id: string; reason: "busy" }[];
  usage: CacheUsage;
}

export type ServerEvent =
  | { type: "project"; reason: string; snapshot: ProjectSnapshot }
  | { type: "job"; job: JobSummary }
  /** The background lane changed (work the app does on its own: the footage index, the automatic visual log). */
  | { type: "background"; state: BackgroundState }
  /** The desktop app's updater changed (GET /api/app-update gives the same; docs/PLAN-AUTO-UPDATE.md). */
  | { type: "app-update"; state: AppUpdateView }
  /** A footage index moved on (progress of the file being indexed; a change of state comes with a "project" event). */
  | { type: "footage"; state: FootageState }
  | { type: "chat"; event: ChatEvent }
  /** The assistant's turn changed an animation's files: one undo step (POST /api/animation-versions/:id/restore). */
  | { type: "animation-version"; version: { id: string; folder: string; label: string } }
  /** The auto edit's run changed (checkpoint, steps, report, undone): GET /api/auto-edit gives the same. */
  | { type: "auto-edit"; run: AutoEditRun | null }
  | { type: "recursos" }
  | { type: "agent"; status: AgentStatus }
  | { type: "agents" }
  | { type: "memory" }
  /**
   * The edit digest (edit-digest.ts): `working` while a final render's record is being written,
   * `ready` when it was written (`edit`: its id), `idle` when it was dropped. GET /api/digest reads it.
   */
  | { type: "digest"; state: "working" | "ready" | "idle"; edit?: string }
  /** "Level volume" is measuring a file (GET /api/loudness/:assetId is still to answer): how far it is, 0 to 1. */
  | { type: "loudness"; assetId: string; progress: number }
  /** learning.json changed (GET /api/learning to read it): the Auto edit card's marks, creativity, style and custom options. */
  | { type: "learning" }
  /** Google Drive connection changed (GET /api/drive/status to read it). */
  | { type: "drive" }
  /**
   * A transcript or its analysis was created/changed (GET /api/transcripts/:assetId to read it).
   * `partial`: while the AI pass runs, the cuts found so far after each chunk (nothing is cached yet).
   */
  | { type: "transcript"; assetId: string; partial?: TranscriptPartial }
  /** Progress of a job of the Text workspace's AI routes (src/server/text-ai.ts). */
  | {
      type: "text-ai";
      job: string;
      kind: TextAiKind | "journey-plan";
      progress: number;
      state: TextAiState;
      error?: string;
      /** The Edit with AI plan's stage (src/server/journey.ts). */
      stage?: "listen" | "look" | "recall" | "write" | "steps";
    }
  | { type: "error"; message: string }
  /** The project file on disk is invalid (an agent is writing it, or made a mistake); `null` when it is fixed. */
  | { type: "file-error"; message: string | null; code?: string };

/** The cuts the AI pass found so far, sent after each chunk (docs/TEXT-JOURNEY.md, 6.2). */
export interface TranscriptPartial {
  assetId: string;
  chunksDone: number;
  chunksTotal: number;
  cuts: CutSuggestion[];
}

/** The AI jobs of the Text workspace (POST /api/text-ai/<kind>, docs/TEXT-JOURNEY.md, 6.4). */
export type TextAiKind = "passages" | "summary" | "keywords" | "highlights" | "translate";
export type TextAiState = "running" | "done" | "error" | "canceled";

/** User settings as the UI sees them (GET /api/settings). The key itself is never sent. */
/**
 * One ElevenLabs API key of the list in Settings (the key itself never
 * leaves the server). Transcription tries the keys in order and moves on to the
 * next one when a key is out of credits, invalid or rate limited.
 */
export interface ElevenLabsKeySummary {
  id: string;
  /** Last characters, e.g. "…a1B2". */
  hint: string;
  label?: string;
  /** Last failure (e.g. "no credits"), cleared on the next success. */
  lastError?: string;
  lastUsedAt?: number;
}

/** Graphics card or processor for video encoding (Settings › Performance). */
export type Acceleration = "gpu" | "cpu";
/** How much of the computer a render may use: "max" (Maximum) or "balanced" (Balanced). */
export type RenderPerformance = "max" | "balanced";

/** GET /api/settings/acceleration: what this computer has. */
export interface AccelerationView {
  preference: Acceleration;
  /** Hardware H.264 encoder that works here (null: none, the processor encodes). */
  encoder: string | null;
  /** E.g. "NVIDIA (NVENC)". */
  label: string | null;
  platform: string;
}

/** POST /api/render body. */
export type { RenderAdvanced } from "../core/render-format.js";
import type { RenderAdvanced } from "../core/render-format.js";

export interface RenderRequest {
  draft?: boolean;
  /** Output file (absolute, or relative to the project folder). */
  output?: string;
  range?: { start: number; end: number };
  performance?: RenderPerformance;
  /** Format, frame rate, size and bitrates (src/core/render-format.ts); left out: the project's settings. */
  advanced?: RenderAdvanced;
  /** "Standard volume": the finished mix at -14 LUFS (src/core/loudness.ts). Left out: on for a final render; never for a draft. */
  loudness?: boolean;
}

/** GET /api/render/defaults: default output files and the folder separator of this computer. */
export interface RenderDefaults {
  final: string;
  draft: string;
  sep: string;
}

export interface SettingsView {
  model: string;
  effort: ChatEffort;
  recursosDir: string;
  recursosDirIsDefault: boolean;
  proxySize: 480 | 720 | 1080;
  animationPreview: "live" | "wait";
  /** Video encoding by the graphics card (when it has a usable one) or by the processor. */
  acceleration: Acceleration;
  apiKey: {
    /** Where the chat's credential comes from. */
    source: "settings" | "env" | "none";
    /** Last characters of the saved key, e.g. "…a1B2". */
    hint?: string;
  };
  models: ChatModelOption[];
  efforts: { id: ChatEffort; label: string }[];
  /** How Claude Code signs in: the user's Claude subscription, or the API key above. */
  agentAuth: "subscription" | "apiKey";
  /** The chat's assistant for new conversations. */
  agent: AgentId;
  /** The first-run setup was finished (or skipped). */
  onboarded: boolean;
  /** The language setting ("auto" = the system's) and the language in use. */
  locale: "auto" | "en-US" | "pt-BR" | "es" | "zh-CN";
  activeLocale: "en-US" | "pt-BR" | "es" | "zh-CN";
  /** Caption font for new projects and the "default style" button. */
  captionFont?: string;
  /** "Save as my default" caption look (a `CaptionPreset`). */
  captionStyle?: {
    ref: number;
    style: Record<string, string | number | boolean | null>;
    /** A custom caption animation, with its code (see CaptionPreset in src/core/captions.ts). */
    custom?: { name: string; code: string; colors?: Record<string, { label: string; value: string }>; letters?: boolean };
    /** Position and width in the frame the look was saved in (saved styles and the last look). */
    place?: { w: number; h: number; x?: number; y?: number; maxWidth?: number; align?: "left" | "center" | "right" };
  };
  /** Saved caption styles (a `CaptionPreset` each, at most 24; docs/TEXT-JOURNEY.md, 6.3). */
  captionStyles?: { id: string; name: string; style: NonNullable<SettingsView["captionStyle"]> }[];
  /** Id of the default saved style (used by Automatic and by new projects). */
  captionStyleDefault?: string;
  /** The last caption look the person used, saved as a style or not (docs/TEXT-JOURNEY.md, 9.1 D2). */
  captionStyleLast?: NonNullable<SettingsView["captionStyle"]>;
  /** ElevenLabs keys for transcription, in the order they are tried. */
  elevenLabsKeys: ElevenLabsKeySummary[];
  /** ELEVENLABS_API_KEY is set on this computer (offered in the setup). */
  elevenLabsEnv: boolean;
  /** Transcription engine used when the person does not choose one. */
  transcribeEngine: TranscribeEngine;
  /** First-run setup choice: download the auto reframe model when the setup is finished (default true). */
  downloadReframeModel: boolean;
  /** Background work the app does on its own (the footage index, the automatic visual log) also runs on battery (default false). */
  backgroundOnBattery: boolean;
  /** Desktop app: a file dragged in is copied into the project (default false: referenced where it is, like "＋"). */
  importCopy: boolean;
  /** The visual log of the media on the timeline is made automatically (default true). */
  visualLogAuto: boolean;
  /** "Learn by itself": after a conversation the app looks once more for preferences worth saving. */
  memoryAuto: boolean;
  /** Other programs on this computer may use the editor's tools over MCP (default false). */
  externalMcp: boolean;
  /** First-run setup choice: download the footage search model (about 750 MB) when the setup is finished (default false). */
  downloadFootageModel: boolean;
  /** First-run setup choice: download the speech meaning model (about 345 MB) when the setup is finished (default false). */
  downloadMeaningModel: boolean;
  downloadScreenTextModel: boolean;
  /** Index the project's footage on its own, in the background, once the model is downloaded (default true). */
  footageIndexAuto: boolean;
  /** Updates (docs/PLAN-AUTO-UPDATE.md): check, download in the background, install at quit, on battery, offer new models, always download extra resources. */
  updateCheck: boolean;
  updateDownload: boolean;
  updateInstallOnQuit: boolean;
  updateOnBattery: boolean;
  updateNotifyResources: boolean;
  updateExtras: boolean;
  settingsFile: string;
  version: string;
  /** Running inside the desktop app. */
  desktop: boolean;
}

/** Transcription engines: ElevenLabs Scribe (online) or whisper.cpp on this computer (src/server/whisper.ts). */
export type TranscribeEngine = "elevenlabs" | "local";

/** GET /api/transcribe/engines: which engines can transcribe right now. */
export interface TranscribeEngines {
  /** At least one ElevenLabs key is saved. */
  elevenlabs: boolean;
  /** The Whisper model is downloaded and whisper-cli was found. */
  local: boolean;
  /** The engine chosen in Settings. */
  default: TranscribeEngine;
  /** Parts of `local`: the model is downloaded / the binary was found. */
  localModel: boolean;
  localBinary: boolean;
}

/** A model downloaded on demand into the settings folder (src/server/model-download.ts). */
export interface ModelDownloadStatus {
  /** e.g. "large-v3-turbo-q5_0", "yolox_s". */
  model: string;
  installed: boolean;
  /** Bytes: of the downloaded file, else the expected size. */
  size: number;
  /** A download is running. */
  downloading?: { received: number; total: number };
  /** Bytes of an interrupted download that the next one resumes from. */
  partial?: number;
  /** Why the last download failed. */
  error?: string;
}

/** GET /api/settings/whisper: the local transcription model (downloaded on demand). */
export interface WhisperModelStatus extends ModelDownloadStatus {
  /** whisper-cli was found (it ships with the app). */
  binary: boolean;
}

/** GET /api/settings/reframe-model: the auto reframe's person detector (YOLOX-s, downloaded on demand). */
export type ReframeModelStatus = ModelDownloadStatus;

/**
 * GET /api/settings/footage-model: the footage search's model (SigLIP 2, three
 * files downloaded one after the other; src/server/footage-model.ts). The
 * sizes and the progress are of the three together. `paused`: a download was
 * stopped and the next one resumes it (`partial` bytes are here).
 */
export interface FootageModelStatus extends ModelDownloadStatus {
  state: "missing" | "downloading" | "paused" | "ready" | "error";
}

/**
 * GET /api/settings/meaning-model: the speech meaning model of the search by
 * meaning (gte-multilingual-base, two files downloaded one after the other;
 * src/server/meaning-model.ts). As FootageModelStatus.
 */
export interface MeaningModelStatus extends ModelDownloadStatus {
  state: "missing" | "downloading" | "paused" | "ready" | "error";
}

/** The editor's tools for programs outside it (src/server/external-mcp.ts; Settings › AI assistants). */
export interface ExternalMcpStatus {
  /** The setting. */
  enabled: boolean;
  port: number;
  /** The listener is up on that port (false while off, with no room on the port, or between the two). */
  listening: boolean;
  /** The address a program connects to. */
  url: string;
  /** The key it presents (`Authorization: Bearer <key>`); null while off. */
  token: string | null;
  /** How many tools it gets. */
  tools: number;
  /** Why it is on and not listening (the port is taken). */
  error?: string;
}

/**
 * GET /api/settings/screen-text-model: the model that reads the text on screen
 * (PP-OCRv6 small, three files downloaded one after the other;
 * src/server/screen-text-model.ts). As FootageModelStatus.
 */
export interface ScreenTextModelStatus extends ModelDownloadStatus {
  state: "missing" | "downloading" | "paused" | "ready" | "error";
}

/**
 * GET /api/settings/face-model: the face model "Who speaks" reads the mouths
 * with (MediaPipe Face Landmarker, two files downloaded one after the other;
 * src/server/face-model.ts). As FootageModelStatus.
 */
export interface FaceModelStatus extends ModelDownloadStatus {
  state: "missing" | "downloading" | "paused" | "ready" | "error";
}

/**
 * A file's footage index (src/server/footage.ts): waiting for its turn in the
 * background lane, being indexed, indexed, or failed. `seconds`: how much of
 * the file is indexed so far (a partial index is already searched).
 */
export interface FootageFileStatus {
  state: "queued" | "running" | "ready" | "error";
  /** 0..1 while it is being indexed (and of a partial index that waits). */
  progress?: number;
  seconds?: number;
  error?: string;
}

/** GET /api/footage. */
export interface FootageState {
  model: FootageModelStatus["state"];
  files: Record<string, FootageFileStatus>;
}

/** POST /api/footage/search: a text (`q`) or a moment to find more of (`like`). */
export interface FootageSearchRequest {
  q?: string;
  like?: { asset: string; time: number };
  /** Only these files. */
  assets?: string[];
  /** "timeline": only what the clips play; "library" (default): every file of the project. */
  scope?: "timeline" | "library";
  limit?: number;
}

export interface FootageSearchHit {
  asset: string;
  /** The range and its best moment, in the file's seconds. */
  start: number;
  end: number;
  peak: number;
  /** 0..1: how likely the hit is what was asked, on one scale for every way (for "more like this": relative to the best hit). */
  score: number;
  /** Under RELEVANCE_WEAK (for "more like this": close to the footage's typical score): maybe not there at all. */
  weak?: boolean;
  /** Found by what is seen (the index), said (a transcript), described (a visual log) or written on screen (the text read on the frames). */
  source: "visual" | "speech" | "log" | "screen";
  /** The other ways that found the same moment (a picture or a line on screen where something is said, a picture inside a line on screen or a described scene). */
  also?: ("visual" | "speech" | "log" | "screen")[];
  /** Speech: the words around the match. Log: the scene's description. Screen: the lines read there. */
  text?: string;
  /** Screen: where the matching lines are, as fractions of the frame (x, y, width, height). */
  box?: [number, number, number, number];
  /** Visual: cosine against the query. */
  similarity?: number;
  /** "meaning": found by the meaning of what is said, not by its words (the range is the whole passage). */
  match?: "meaning";
  /** Where the best moment shows on the timeline (absent: that part of the file is not in the edit). */
  timeline?: { clip: string; time: number }[];
}

export interface FootageSearchResponse {
  hits: FootageSearchHit[];
  /**
   * How much was looked at: files in the scope, how many of them have an index
   * (complete or partial), the seconds of footage compared with the query and
   * the seconds there are (so the interface can say "62% searched").
   */
  looked: { files: number; indexed: number; seconds: number; total: number };
  model: FootageModelStatus["state"];
  /** The search by meaning: its model's state, the files in the scope with a transcript, how many of them were searched by meaning. */
  meaning?: { model: MeaningModelStatus["state"]; files: number; indexed: number };
  /** The text on screen: its model's state, the files in the scope that can be read, how many of them were read completely. */
  screenText?: { model: ScreenTextModelStatus["state"]; files: number; indexed: number };
}

/** The text on screen of one file (video, photo, rendered animation). */
export interface ScreenTextFileStatus {
  state: "queued" | "running" | "ready" | "error";
  progress?: number;
  error?: string;
}

/** The search by meaning's index of one transcribed file. */
export interface MeaningFileStatus {
  state: "queued" | "running" | "ready" | "error";
  progress?: number;
  error?: string;
}

/** GET /api/about: "Sobre o ChrisCut". */
export interface AboutView {
  name: string;
  version: string;
  author: string;
  repository: string;
  /** ChrisCut's own license (SPDX id, "Apache-2.0"); its text is the repository's LICENSE file. */
  license: string;
  /** The generated license list (licenses.json) exists; served by GET /api/about/licenses. */
  licenses: boolean;
  /** Full license texts (THIRD-PARTY-NOTICES.txt), served by GET /api/about/notices. */
  notices: boolean;
  /** The app's terms of use and privacy policy (assets/terms/terms.txt), served by GET /api/about/terms. */
  terms: boolean;
}

/** One item of the license list (scripts/licenses.mjs). */
export interface LicenseItem {
  name: string;
  version: string;
  license: string;
  url: string;
  note?: string;
}

/** GET /api/about/licenses: third-party software that ships with the app. */
export interface LicensesView {
  app: { name: string; productName: string; version: string };
  /** Bundled software that is not (only) an npm dependency: Electron/Chromium, ffmpeg, fonts… */
  components: LicenseItem[];
  /** npm packages shipped in the app (production dependencies and theirs). */
  packages: LicenseItem[];
}

// ---- AI assistants (src/server/agents.ts)

export type AgentId = "claude" | "codex" | "gemini" | "opencode";

export interface AgentInstall {
  /** "app": downloaded by ChrisCut; "system": found on the machine. */
  source: "app" | "system";
  path: string;
  version?: string;
  /** Run the file with Node (the app's Electron as Node in the desktop app). */
  runner?: "node";
  /** Variables the agent needs (absolute paths inside the app's copy, e.g. CODEX_PATH). */
  env?: Record<string, string>;
}

export interface AgentAuth {
  ok: boolean;
  /** How, in words for the user (in the app's language): "OPENAI_API_KEY variable", "account connected"… */
  via?: string;
  /** How, for the code: a key saved in the app, the CLI's account, an environment variable, the free tier. */
  method?: "key" | "account" | "env" | "free";
  /** A key found in this environment variable that the assistant does not use by itself (the setup offers to keep it). */
  envFound?: string;
}

/** What the API returns about an assistant. */
export interface AgentSummary {
  id: AgentId;
  name: string;
  vendor: string;
  blurb: string;
  protocol: "claude-sdk" | "acp";
  install: AgentInstall | null;
  /** Version a download gets. */
  available: string;
  auth: AgentAuth;
  /** Ready to chat: installed and signed in (or free). */
  ready: boolean;
  installing?: { received: number; total: number };
  login?: { status: "running" | "error"; message?: string; url?: string };
  error?: string;
  savedKey?: { provider: string; label: string; url: string; saved: boolean };
}


// ---------------------------------------------------------------- Remotion

/** Remotion's install and the license the user declared (GET /api/remotion). */
export interface RemotionStatus {
  installed: boolean;
  /** Version this app installs. */
  version: string;
  /** An older installed version (this app wants `version`). */
  installedVersion?: string;
  installing?: { received: number; total: number; done: number; count: number };
  error?: string;
  license: "free" | "company" | null;
}
