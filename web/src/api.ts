/** Talks to the local server (HTTP + WebSocket). */
import type { AskBody } from "../../src/core/journey-chips.js";
import type { Project, ProjectInput, SubtitleStyle } from "../../src/schema/project.js";
import type { CaptionPreset, SavedCaptionStyle } from "../../src/core/captions.js";
import type { AutoEditOptions, AutoEditRun } from "../../src/core/auto-edit.js";
import type { LastOptions, LearnedEdit, Learning } from "../../src/core/learning.js";
import type { DirectorScript, JourneyPlan, JourneyStart, StepId, Stretch } from "../../src/core/journey.js";
import type { AppUpdateView } from "../../src/core/app-update.js";
import type { MadeSound } from "../../src/core/sounds.js";
import type {
  CacheCleanResult,
  CacheUsage,
  CatalogQuery,
  CatalogResult,
  ChatContext,
  ChatSessionInfo,
  ChatState,
  ChatScreen,
  JobSummary,
  ProjectSnapshot,
  RecursoCategory,
  BackgroundState,
  FootageModelStatus,
  MeaningModelStatus,
  ScreenTextModelStatus,
  ExternalMcpStatus,
  FootageSearchRequest,
  FootageSearchResponse,
  FootageState,
  ReframeModelStatus,
  RecursosState,
  ServerEvent,
  SettingsView,
  AgentStatus,
  AgentSummary,
  AgentId,
  MemoryView,
  AboutView,
  LicensesView,
  AccelerationView,
  RenderDefaults,
  RenderRequest,
  RemotionStatus,
  TextAiKind,
  TextAiState,
  TranscribeEngine,
  TranscribeEngines,
  WhisperModelStatus,
} from "../../src/server/types.js";
import type { TranscriptBundle } from "../../src/core/transcript.js";
import type { AudioEnvelope } from "../../src/core/audio-envelope.js";
import type { LoudnessMeasure } from "../../src/core/loudness.js";
import type { ScriptSources } from "../../src/core/script.js";
import { t } from "../../src/i18n/index.js";

// ---------- Edit with AI (docs/AI-JOURNEY.md 5)

export type { JourneyStart };
/** POST /api/journey/plan. */
export interface JourneyPlanBody {
  request: string;
  scope: "video" | "stretch";
  range?: { start: number; end: number };
  at?: number;
  material: string[];
  chosen?: Record<string, string>;
  /** The chips of the Request screen (`chipsRequest`). */
  asks?: AskBody[];
  not?: string[];
  only?: boolean;
  example?: string;
  newVideo?: boolean;
  noAsk?: boolean;
  /** "The usual": the person's habits count as asked. */
  usual?: boolean;
  job: string;
}
/** The build's body (POST /api/chat with `journey`, POST /api/journey/apply). */
export interface JourneyBuild {
  plan: string;
  base: string;
  prebuilt: Project;
  fields: { id: string; final: string; how: "kept" | "chose" | "asked" }[];
  steps: { id: StepId; on: boolean; visited: boolean }[];
  script: DirectorScript;
  ordered?: boolean;
  textEdited?: boolean;
  decisions: {
    framing: { beat: string; target?: { t: number; box: [number, number, number, number] }; offset?: { x: number; y: number }; center?: boolean; framing?: string; smoothness?: string; position?: string }[];
    narration: { beat: string; text: string; tone?: string }[];
    music?: { from: "own" | "catalog"; id: string };
    captions: { what: "all" | "keywords"; translation?: { language: string; lines: { said: string; text: string }[] } };
  };
}
export interface TtsVoiceView {
  id: string;
  name: string;
  category: string;
  usable: boolean;
  hasSample: boolean;
  gender?: string;
  age?: string;
  accent?: string;
  language?: string;
  description?: string;
  use?: string;
}
export interface TtsVoiceListView {
  hasKey: boolean;
  account: { tier: string | null; used: number | null; limit: number | null; plan: "free" | "paid" | "unknown" } | null;
  voices: TtsVoiceView[];
  recommended?: string[];
  paidOnly?: number;
  note?: string;
}
export type BeatsView = { bpm: number; confidence: number; beats: number[] } | { none: true };
export type EditListItem = Pick<LearnedEdit, "id" | "title" | "kind" | "rendered" | "aspect" | "duration" | "line"> & { missing: boolean; here: boolean };
export interface DigestStatus {
  digest: { id: string; summary: string; off?: boolean } | null;
  saved: { id: string; text: string; scope: "global" | "project" }[];
  state: "idle" | "working";
}

/** One entry of GET /api/transcripts. */
export interface TranscriptListItem {
  assetId: string;
  hasAnalysis: boolean;
  createdAt: string;
}

/** Thrown by saveProject when the project file changed on disk since `base`: carries the current snapshot. */
export interface SaveConflict extends Error {
  conflict?: ProjectSnapshot & { fonts?: string[] };
}

export interface ApiError {
  error: string;
  code?: string;
  job?: string;
  issues?: { path: string; message: string }[];
}

/**
 * What every call made through `req` throws on an HTTP error: `message` is the
 * server's `error` (already in the interface language), with the status and the
 * body's `code` / `job` when it sent them.
 */
export interface ApiFailure extends Error {
  status?: number;
  code?: string;
  job?: string;
}

async function req<T>(method: string, url: string, body?: unknown, headers: Record<string, string> = {}): Promise<T> {
  const r = await fetch(url, {
    method,
    headers: body !== undefined ? { "content-type": "application/json", ...headers } : headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) {
    const e = data as ApiError;
    const msg = e.issues?.length ? e.issues.map((i) => `${i.path}: ${i.message}`).join("\n") : e.error;
    const err: SaveConflict & ApiFailure = new Error(msg || `HTTP ${r.status}`);
    err.status = r.status;
    if (typeof e.code === "string") err.code = e.code;
    if (typeof e.job === "string") err.job = e.job;
    if (r.status === 409) err.conflict = (data as { details?: SaveConflict["conflict"] }).details;
    throw err;
  }
  return data as T;
}

// ---------- the Text workspace's AI jobs (src/server/text-ai.ts, docs/TEXT-JOURNEY.md 6.4)

/**
 * Optional on every text-ai POST: the browser's own job id (letters, digits,
 * `-`, `_`, at most 64; not a kind name, not "revision"), so a Cancel can call
 * `api.textAiCancel(job)` while the POST is still waiting for its answer.
 */
export interface TextAiJobOption {
  job?: string;
}

/** `ranges`: word ids of the file's transcript, sorted, overlapping or touching ranges joined. */
export interface TextAiPassagesAnswer {
  job: string;
  ranges: { from: number; to: number; why: string }[];
}
/** `cuts`: script indices (buildScript with default options) to remove, sorted and joined. */
export interface TextAiSummaryAnswer {
  job: string;
  revision: string;
  cuts: { from: number; to: number; note: string }[];
}
/** `words`: script indices of played words, sorted, no repeats. */
export interface TextAiKeywordsAnswer {
  job: string;
  revision: string;
  words: number[];
}
/** `items`: 15–60 s each, not overlapping, best first; `from`/`to` are script indices. */
export interface TextAiHighlightsAnswer {
  job: string;
  revision: string;
  /** Best first. `score` 0–100 (how well the stretch holds alone, the AI's estimate) with its `reason`, when the AI gave them. */
  items: { title: string; from: number; to: number; quote: string; score?: number; reason?: string }[];
}
/** `texts`: one translated text per caption sent (or per project caption, in stored order); `language` canonical BCP 47. */
export interface TextAiTranslateAnswer {
  job: string;
  language: string;
  texts: string[];
}
/** GET /api/text-ai/:job (the last 20 finished jobs are kept in memory). */
export interface TextAiJobView {
  job: string;
  kind: TextAiKind;
  state: TextAiState;
  progress: number;
  error?: string;
  result?: TextAiPassagesAnswer | TextAiSummaryAnswer | TextAiKeywordsAnswer | TextAiHighlightsAnswer | TextAiTranslateAnswer;
}

/**
 * Why a text-ai call failed, from the error it threw: "stale" (409, the script
 * changed: read the doc again and offer Try again), "canceled" (409), "running"
 * (409, that job id is still running), "bad_answer" (502, the AI answered badly
 * twice), "ai" (any other 502: the AI failed), or "other". Show `e.message` as is
 * in every failed state: it is already in the interface language.
 */
export type TextAiFailureKind = "stale" | "canceled" | "running" | "bad_answer" | "ai" | "other";
export function textAiFailure(e: unknown): TextAiFailureKind {
  const f = e as ApiFailure | null;
  if (f?.code === "stale" || f?.code === "canceled" || f?.code === "running" || f?.code === "bad_answer") return f.code;
  return f?.status === 502 ? "ai" : "other";
}

/**
 * What `PUT /api/settings` takes. The caption looks may be sent as the
 * `CaptionPreset`s the interface works with (src/core/captions.ts).
 */
export type SettingsPatch = Partial<
  Pick<
    SettingsView,
    | "model"
    | "effort"
    | "recursosDir"
    | "proxySize"
    | "animationPreview"
    | "agentAuth"
    | "acceleration"
    | "agent"
    | "onboarded"
    | "locale"
    | "captionFont"
    | "captionStyleDefault"
    | "transcribeEngine"
    | "downloadReframeModel"
    | "backgroundOnBattery"
    | "importCopy"
    | "visualLogAuto"
    | "memoryAuto"
    | "downloadFootageModel"
    | "downloadMeaningModel"
    | "downloadScreenTextModel"
    | "footageIndexAuto"
    | "updateCheck"
    | "updateDownload"
    | "updateInstallOnQuit"
    | "updateOnBattery"
    | "updateNotifyResources"
    | "updateExtras"
  >
> & {
  apiKey?: string | null;
  captionStyle?: SettingsView["captionStyle"] | CaptionPreset;
  captionStyles?: NonNullable<SettingsView["captionStyles"]> | SavedCaptionStyle[];
  captionStyleLast?: SettingsView["captionStyleLast"] | CaptionPreset;
};

export const api = {
  project: () => req<ProjectSnapshot & { fonts: string[] }>("GET", "/api/project"),
  /** `base`: content key of the version this edit started from (see core/content-key.ts). */
  saveProject: (p: ProjectInput, base?: string) => req<ProjectSnapshot>("PUT", "/api/project", p, base ? { "x-chris-base": base } : {}),
  render: (r: RenderRequest) => req<JobSummary>("POST", "/api/render", r),
  /** How loud an asset's file is ("Level volume"); measured once, then from the project's cache. */
  loudness: (assetId: string) => req<LoudnessMeasure>("GET", `/api/loudness/${encodeURIComponent(assetId)}`),
  /** Colour: copies a LUT file (.cube) into the project (checked by the server) and gives its path there. */
  saveLut: (name: string, text: string) => req<{ path: string }>("POST", "/api/lut", { name, text }),
  /** Freeze frame: a still of clip `clipId`'s frame at timeline time `t`, put at a cut (one undo). */
  freezeFrame: (clipId: string, t: number) => req<{ assetId: string; clipId: string }>("POST", "/api/freeze", { clipId, t }),
  renderDefaults: () => req<RenderDefaults>("GET", "/api/render/defaults"),
  jobs: () => req<JobSummary[]>("GET", "/api/jobs"),
  job: (id: string) => req<JobSummary>("GET", `/api/jobs/${encodeURIComponent(id)}`),
  cancel: (id: string) => req<{ canceled: boolean }>("POST", `/api/jobs/${id}/cancel`),
  outputUrl: (id: string) => `/api/jobs/${id}/output`,
  recursos: () => req<RecursosState>("GET", "/api/recursos"),
  recursoUrl: (path: string) => `/api/recursos/file?path=${encodeURIComponent(path)}`,
  recursosAdd: (category: RecursoCategory, paths: string[]) => req<{ paths: string[] }>("POST", "/api/recursos/add", { category, paths }),
  recursosFromAsset: (category: RecursoCategory, assetId: string) => req<{ paths: string[] }>("POST", "/api/recursos/from-asset", { category, assetId }),
  recursosRemove: (path: string) => req<{ ok: true }>("DELETE", `/api/recursos?path=${encodeURIComponent(path)}`),
  recursosImport: (path: string) => req<{ assetId: string }>("POST", "/api/recursos/import", { path }),
  recursosUpload: async (category: RecursoCategory, file: File): Promise<{ path: string }> => {
    const r = await fetch(`/api/recursos/upload?category=${category}&name=${encodeURIComponent(file.name)}`, {
      method: "POST",
      headers: { "content-type": "application/octet-stream" },
      body: file,
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error((data as ApiError).error || `HTTP ${r.status}`);
    return data as { path: string };
  },
  catalogSearch: (q: CatalogQuery) => {
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== "" && v !== false) params.set(k, String(v === true ? 1 : v));
    return req<CatalogResult>("GET", `/api/catalog/search?${params}`);
  },
  catalogPreviewUrl: (id: string) => `/api/catalog/preview?id=${encodeURIComponent(id)}`,
  catalogDownload: (id: string, importToProject = false, category?: "efeitos") => req<{ path: string; assetId?: string }>("POST", "/api/catalog/download", { id, import: importToProject, category }),
  // Sounds made to order (src/server/sounds.ts): ElevenLabs credits, each request paid once.
  sounds: () => req<{ hasKey: boolean }>("GET", "/api/sounds"),
  soundEffect: (o: { text: string; seconds?: number; take?: number }) => req<MadeSound>("POST", "/api/sounds/effect", o),
  soundMusic: (o: { prompt: string; seconds?: number; instrumental?: boolean; take?: number }) => req<MadeSound>("POST", "/api/sounds/music", o),
  openProject: (file: string) => req<ProjectSnapshot>("POST", "/api/project/open", { file }),
  /** Writes `project` as a new project file next to the open one ("<name>.chris", " 2"… when taken); does not open it. */
  deriveProject: (name: string, project: Project | ProjectInput) => req<{ file: string }>("POST", "/api/project/derive", { name, project }),
  /** Writes a custom caption animation's file into the project; the value for subtitles.style.custom comes back. */
  writeCaptionAnimation: (b: { name: string; code?: string; colors?: Record<string, { label: string; value: string }>; letters?: boolean }) =>
    req<{ custom: NonNullable<SubtitleStyle["custom"]> }>("POST", "/api/caption-animation", b),
  settings: () => req<SettingsView>("GET", "/api/settings"),
  acceleration: () => req<AccelerationView>("GET", "/api/settings/acceleration"),
  about: () => req<AboutView>("GET", "/api/about"),
  licenses: () => req<LicensesView>("GET", "/api/about/licenses"),
  saveSettings: (patch: SettingsPatch) => req<SettingsView>("PUT", "/api/settings", patch),
  addElevenLabsKey: (key: string, label?: string) => req<SettingsView>("POST", "/api/settings/elevenlabs-keys", { key, label }),
  /** Keeps the key of the ELEVENLABS_API_KEY variable. */
  addElevenLabsEnvKey: () => req<SettingsView>("POST", "/api/settings/elevenlabs-keys", { fromEnv: true }),
  removeElevenLabsKey: (id: string) => req<SettingsView>("DELETE", `/api/settings/elevenlabs-keys/${encodeURIComponent(id)}`),
  orderElevenLabsKeys: (ids: string[]) => req<SettingsView>("PUT", "/api/settings/elevenlabs-keys/order", { ids }),
  testElevenLabsKey: (id: string) => req<{ ok: true; detail?: string }>("POST", `/api/settings/elevenlabs-keys/${encodeURIComponent(id)}/test`, {}),
  transcripts: () => req<TranscriptListItem[]>("GET", "/api/transcripts"),
  /** The loudness of an asset's sound (to place cuts where it is quiet), or null when it has none. */
  envelope: async (assetId: string): Promise<AudioEnvelope | null> => {
    const r = await fetch(`/api/envelope/${encodeURIComponent(assetId)}`);
    if (!r.ok) return null;
    return (await r.json().catch(() => null)) as AudioEnvelope | null;
  },
  /** The transcript of an asset, or null when there is none yet. */
  transcript: async (assetId: string): Promise<TranscriptBundle | null> => {
    const r = await fetch(`/api/transcripts/${encodeURIComponent(assetId)}`);
    if (r.status === 404) return null;
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error((data as ApiError).error || `HTTP ${r.status}`);
    return data as TranscriptBundle;
  },
  transcribe: (assetId: string, o: { force?: boolean; language?: string; engine?: TranscribeEngine } = {}) => req<JobSummary>("POST", `/api/transcripts/${encodeURIComponent(assetId)}`, o),
  /** Stops the file's running or queued transcription or analysis; `canceled: false` when nothing was running. */
  cancelTranscribe: (assetId: string) => req<{ canceled: boolean }>("DELETE", `/api/transcripts/${encodeURIComponent(assetId)}/job`),
  /** Which transcription engines can work right now (ElevenLabs key saved, Whisper model downloaded). */
  transcribeEngines: () => req<TranscribeEngines>("GET", "/api/transcribe/engines"),
  whisper: () => req<WhisperModelStatus>("GET", "/api/settings/whisper"),
  whisperDownload: () => req<WhisperModelStatus>("POST", "/api/settings/whisper/download", {}),
  whisperCancel: () => req<WhisperModelStatus>("DELETE", "/api/settings/whisper/download"),
  whisperRemove: () => req<WhisperModelStatus>("DELETE", "/api/settings/whisper"),
  /** The auto reframe model (the YOLOX person detector), downloaded on demand. */
  reframeModel: () => req<ReframeModelStatus>("GET", "/api/settings/reframe-model"),
  reframeModelDownload: () => req<ReframeModelStatus>("POST", "/api/settings/reframe-model/download", {}),
  reframeModelCancel: () => req<ReframeModelStatus>("DELETE", "/api/settings/reframe-model/download"),
  reframeModelRemove: () => req<ReframeModelStatus>("DELETE", "/api/settings/reframe-model"),
  /** The open project's cache by kind, and cleaning the kinds named (server/cache-usage.ts). */
  cache: () => req<CacheUsage>("GET", "/api/cache"),
  cleanCache: (kinds: string[]) => req<CacheCleanResult>("POST", "/api/cache/clean", { kinds }),
  /** The footage search model (SigLIP 2, three files), downloaded on demand. */
  footageModel: () => req<FootageModelStatus>("GET", "/api/settings/footage-model"),
  footageModelDownload: () => req<FootageModelStatus>("POST", "/api/settings/footage-model/download", {}),
  footageModelCancel: () => req<FootageModelStatus>("DELETE", "/api/settings/footage-model/download"),
  footageModelRemove: () => req<FootageModelStatus>("DELETE", "/api/settings/footage-model"),
  meaningModel: () => req<MeaningModelStatus>("GET", "/api/settings/meaning-model"),
  meaningModelDownload: () => req<MeaningModelStatus>("POST", "/api/settings/meaning-model/download", {}),
  meaningModelCancel: () => req<MeaningModelStatus>("DELETE", "/api/settings/meaning-model/download"),
  meaningModelRemove: () => req<MeaningModelStatus>("DELETE", "/api/settings/meaning-model"),
  externalMcp: () => req<ExternalMcpStatus>("GET", "/api/settings/external-mcp"),
  setExternalMcp: (patch: { enabled?: boolean; port?: number }) => req<ExternalMcpStatus>("PUT", "/api/settings/external-mcp", patch),
  newExternalMcpKey: () => req<ExternalMcpStatus>("POST", "/api/settings/external-mcp/token", {}),
  screenTextModel: () => req<ScreenTextModelStatus>("GET", "/api/settings/screen-text-model"),
  screenTextModelDownload: () => req<ScreenTextModelStatus>("POST", "/api/settings/screen-text-model/download", {}),
  screenTextModelCancel: () => req<ScreenTextModelStatus>("DELETE", "/api/settings/screen-text-model/download"),
  screenTextModelRemove: () => req<ScreenTextModelStatus>("DELETE", "/api/settings/screen-text-model"),
  /** Footage search (server/footage.ts): each file's index, the search, indexing files now (in front), a result's picture. */
  footage: () => req<FootageState>("GET", "/api/footage"),
  footageSearch: (r: FootageSearchRequest) => req<FootageSearchResponse>("POST", "/api/footage/search", r),
  footageIndex: (assets?: string[]) => req<FootageState>("POST", "/api/footage/index", assets ? { assets } : {}),
  /** A file's frame and the people in it, by file (the journey's Framing step: no clip yet). */
  reframeAssetFrameUrl: (assetId: string, time: number) => `/api/reframe/asset/${encodeURIComponent(assetId)}/frame?t=${Math.max(0, time).toFixed(3)}`,
  reframeAssetDetect: (assetId: string, time: number) =>
    req<{ t: number; width: number; height: number; people: { box: [number, number, number, number]; score: number }[] }>("POST", `/api/reframe/asset/${encodeURIComponent(assetId)}/detect`, { t: time }),
  footageThumbUrl: (assetId: string, time: number) => `/api/footage/thumb/${encodeURIComponent(assetId)}?t=${Math.max(0, Math.round(time * 10) / 10)}`,
  /** The background lane (work the app does on its own): its state, and the person's pause. */
  background: () => req<BackgroundState>("GET", "/api/background"),
  setBackground: (paused: boolean) => req<BackgroundState>("POST", "/api/background", { paused }),
  // Updates (desktop app; docs/PLAN-AUTO-UPDATE.md).
  appUpdate: () => req<AppUpdateView>("GET", "/api/app-update"),
  appUpdateCheck: () => req<AppUpdateView>("POST", "/api/app-update/check"),
  appUpdateDownload: () => req<AppUpdateView>("POST", "/api/app-update/download"),
  appUpdateInstall: () => req<AppUpdateView>("POST", "/api/app-update/install"),
  appUpdateSeen: () => req<AppUpdateView>("POST", "/api/app-update/seen"),
  appUpdateResources: (ids: string[]) => req<AppUpdateView>("POST", "/api/app-update/resources", { ids }),
  analyzeTranscript: (assetId: string, instructions?: string) =>
    req<JobSummary>("POST", `/api/transcripts/${encodeURIComponent(assetId)}/analyze`, { instructions: instructions || undefined }),
  // The Text workspace's AI jobs: each POST answers when its job ends; progress comes as `text-ai` events.
  // Errors throw an ApiFailure: tell them apart with textAiFailure(e).
  /** Passages worth keeping in one transcribed file (S1b). */
  textAiPassages: (b: { assetId: string; instructions?: string } & TextAiJobOption) => req<TextAiPassagesAnswer>("POST", "/api/text-ai/passages", b),
  /** Cuts that bring the edit to about `targetSeconds`. */
  textAiSummary: (b: { targetSeconds: number; instructions?: string; revision?: string } & TextAiJobOption) => req<TextAiSummaryAnswer>("POST", "/api/text-ai/summary", b),
  /** Key words of the edit (for key-word captions). */
  textAiKeywords: (b: { revision?: string } & TextAiJobOption = {}) => req<TextAiKeywordsAnswer>("POST", "/api/text-ai/keywords", b),
  /** Highlights for short videos; `count` 1–10, default 3; `avoid`: the ranges already found, so others come back. */
  textAiHighlights: (b: { revision?: string; count?: number; avoid?: { from: number; to: number }[] } & TextAiJobOption = {}) => req<TextAiHighlightsAnswer>("POST", "/api/text-ai/highlights", b),
  /** Captions (`items`, else the project's) translated to `language` (BCP 47); the project is not changed. */
  textAiTranslate: (b: { language: string; items?: { text: string; context?: string }[] } & TextAiJobOption) => req<TextAiTranslateAnswer>("POST", "/api/text-ai/translate", b),
  /** Cancels a job by its id, or every running job of a kind; answers how many were running. */
  textAiCancel: (jobOrKind: string) => req<{ canceled: number }>("DELETE", `/api/text-ai/${encodeURIComponent(jobOrKind)}`),
  /** The current `scriptRevision` of the edit (the browser cannot compute it), to pass as `revision`. */
  textAiRevision: () => req<{ revision: string }>("GET", "/api/text-ai/revision"),
  /** A job's state and, once done, its result (after the person left the screen). */
  textAiJob: (job: string) => req<TextAiJobView>("GET", `/api/text-ai/${encodeURIComponent(job)}`),
  checkKey: (apiKey?: string) => req<{ ok: true }>("POST", "/api/settings/check-key", { apiKey }),
  chat: () => req<ChatState>("GET", "/api/chat"),
  chatPermission: (id: string, allow: boolean) => req<{ ok: true }>("POST", "/api/chat/permission", { id, allow }),
  /** Puts an animation's folder back as it was before (or after) a change the assistant made (src/server/animation-versions.ts). */
  restoreAnimationVersion: (id: string, to: "before" | "after") => req<{ ok: true }>("POST", `/api/animation-versions/${encodeURIComponent(id)}/restore`, { to }),
  chatQuestion: (id: string, answers: Record<string, string> | null) => req<{ ok: true }>("POST", "/api/chat/question", { id, answers }),
  remotion: () => req<RemotionStatus>("GET", "/api/remotion"),
  remotionInstall: (license: "free" | "company", key?: string) => req<RemotionStatus>("POST", "/api/remotion/install", { license, key }),
  remotionLicense: (license: "free" | "company", key?: string) => req<RemotionStatus>("PUT", "/api/remotion/license", { license, key }),
  remotionUninstall: () => req<RemotionStatus>("DELETE", "/api/remotion"),
  agents: () => req<{ agents: AgentSummary[]; default: AgentId }>("GET", "/api/agents"),
  agentInstall: (id: AgentId) => req<AgentSummary>("POST", `/api/agents/${id}/install`, {}),
  agentUninstall: (id: AgentId) => req<AgentSummary>("DELETE", `/api/agents/${id}`),
  /** Sign in through an ACP agent (Codex, Gemini): it opens the browser. */
  agentSignIn: (id: AgentId, method?: string) => req<AgentSummary>("POST", `/api/agents/${id}/login`, { method }),
  agentSignInCancel: (id: AgentId) => req<AgentSummary>("POST", `/api/agents/${id}/login/cancel`, {}),
  /** Saves (or with null removes) an API key of a provider: anthropic, openai, google, openrouter. */
  agentKey: (provider: string, key: string | null) => req<{ agents: AgentSummary[] }>("PUT", `/api/agents/keys/${provider}`, { key }),
  /** Keeps the key of an environment variable the assistant does not read by itself (ANTHROPIC_API_KEY for Claude Code). */
  agentKeyFromEnv: (provider: string, variable: string) => req<{ agents: AgentSummary[] }>("PUT", `/api/agents/keys/${provider}`, { fromEnv: variable }),
  agent: () => req<AgentStatus>("GET", "/api/agent"),
  agentLogin: () => req<AgentStatus>("POST", "/api/agent/login", {}),
  agentLoginCode: (code: string) => req<{ ok: true }>("POST", "/api/agent/login/code", { code }),
  agentLoginCancel: () => req<AgentStatus>("POST", "/api/agent/login/cancel", {}),
  agentLogout: () => req<AgentStatus>("POST", "/api/agent/logout", {}),
  memory: () => req<MemoryView>("GET", "/api/memory"),
  saveMemory: (m: { global?: string; project?: string }) => req<MemoryView>("PUT", "/api/memory", m),
  chatSend: (text: string, context: ChatContext, files: string[] = [], autoEdit?: AutoEditOptions, speakerCheck?: { clips: string[] }, more: { shown?: string[]; refine?: string; journey?: JourneyBuild } = {}) =>
    req<{ ok: true; run?: AutoEditRun }>("POST", "/api/chat", {
      text,
      context,
      files,
      ...(autoEdit ? { autoEdit } : {}),
      ...(more.journey ? { journey: more.journey } : {}),
      ...(speakerCheck ? { speakerCheck } : {}),
      ...(more.shown ? { shown: more.shown } : {}),
      ...(more.refine ? { refine: more.refine } : {}),
    }),
  // ---------- Edit with AI (src/server/journey.ts, docs/AI-JOURNEY.md 5)
  journeyStart: () => req<JourneyStart>("GET", "/api/journey/start"),
  journeyPlan: (body: JourneyPlanBody) => req<JourneyPlan & { job: string }>("POST", "/api/journey/plan", body),
  journeyPlanCancel: (job: string) => req<{ canceled: boolean }>("DELETE", `/api/journey/plan/${encodeURIComponent(job)}`),
  journeyRevise: (body: { plan: JourneyPlan; where?: { step?: string; beat?: string }; text: string; script?: DirectorScript; ordered?: boolean; request?: { request: string; material: string[]; range?: { start: number; end: number }; chosen: Record<string, string>; newVideo?: boolean } }) =>
    req<{ plan: JourneyPlan; changed: string[]; because?: string }>("POST", "/api/journey/revise", body),
  journeyResolve: (id: string) => req<JourneyPlan>("POST", `/api/journey/${encodeURIComponent(id)}/resolve`, {}),
  journeyLeft: (id: string) => req<{ ok: true }>("POST", `/api/journey/${encodeURIComponent(id)}/left`, {}),
  journeyHold: (id: string) => req<{ ok: true }>("POST", `/api/journey/${encodeURIComponent(id)}/hold`, {}),
  journeyApply: (body: JourneyBuild) => req<{ run: AutoEditRun }>("POST", "/api/journey/apply", body),
  journeyStretches: () => req<{ stretches: Stretch[] }>("GET", "/api/journey/stretches"),
  journeyRecheck: (run: string) => req<{ stretch: Stretch }>("POST", `/api/journey/stretches/${encodeURIComponent(run)}/recheck`, {}),
  journeyKeepMemory: (id: string) => req<{ ok: true }>("POST", `/api/journey/memory/${encodeURIComponent(id)}/keep`, {}),
  styleForget: (kind: string, field: string, value: string) => req<{ undo: string }>("POST", "/api/learning/style/forget", { kind, field, value }),
  /** Takes a request off the Request screen's chips. */
  askForget: (id: string) => req<{ undo: string }>("DELETE", `/api/learning/asks/${encodeURIComponent(id)}`),
  learningUndo: (token: string) => req<Learning>("POST", "/api/learning/undo", { token }),
  ttsVoices: (fresh = false) => req<TtsVoiceListView>("GET", `/api/tts/voices?fresh=${fresh ? 1 : 0}`),
  ttsEstimate: (text: string, model: "expressive" | "fast", speed: number) => req<{ seconds: number; credits: number }>("POST", "/api/tts/estimate", { text, model, speed }),
  ttsSampleUrl: (voiceId: string) => `/api/tts/sample/${encodeURIComponent(voiceId)}`,
  beats: (assetId: string) => req<BeatsView>("GET", `/api/beats/${encodeURIComponent(assetId)}`),
  catalogBeats: (id: string) => req<BeatsView>("GET", `/api/catalog/beats?id=${encodeURIComponent(id)}`),
  edits: () => req<EditListItem[]>("GET", "/api/edits"),
  editForget: (id: string) => req<{ undo: string }>("DELETE", `/api/edits/${encodeURIComponent(id)}`),
  digest: () => req<DigestStatus>("GET", "/api/digest"),
  digestOff: (off: boolean) => req<{ undo?: string }>("POST", "/api/digest/off", { off }),
  learningAllow: (what: "memory" | "edit" | "style" | "ask", key: string) => req<Learning>("POST", "/api/learning/forgotten/allow", { what, key }),
  learningReset: () => req<{ undo: string }>("POST", "/api/learning/reset", {}),
  /** Auto edit: the current or last run (steps, report), whether this editor makes visual logs, and what is ready here. */
  autoEdit: () => req<{ run: AutoEditRun | null; visualLog: boolean; capabilities?: { narration: boolean } }>("GET", "/api/auto-edit"),
  /** What the app learned about how the person works (the Auto edit card's marks, runs and custom options). */
  learning: () => req<Learning>("GET", "/api/learning"),
  setAutoEditPrefs: (p: { creativity?: 1 | 2 | 3 | 4; style?: string; last?: LastOptions }) => req<Learning>("PATCH", "/api/learning/auto-edit", p),
  addChip: (c: { label: string; meaning: string; scope: "global" | "project" }) => req<Learning>("POST", "/api/learning/chips", c),
  removeChip: (id: string) => req<Learning>("DELETE", `/api/learning/chips/${encodeURIComponent(id)}`),
  /** A memory card's buttons: undo (forget the item) and move (to the other memory). */
  memoryUndo: (id: string) => req<{ ok: true }>("DELETE", `/api/memory/items/${encodeURIComponent(id)}`),
  memoryMove: (id: string) => req<{ ok: true; item: { scope: "global" | "project"; id: string; text: string } }>("POST", `/api/memory/items/${encodeURIComponent(id)}/move`, {}),
  /** Auto edit: the project goes back to the checkpoint of the last run. */
  autoEditUndo: () => req<{ run: AutoEditRun }>("POST", "/api/auto-edit/undo", {}),
  /** Uploads a file to the attachments folder; `replace` (an attachment's path) writes over it instead. */
  chatAttach: async (file: Blob, name = (file as File).name, replace?: string): Promise<{ path: string; name: string; size: number }> => {
    const q = `name=${encodeURIComponent(name)}${replace ? `&replace=${encodeURIComponent(replace)}` : ""}`;
    const r = await fetch(`/api/chat/attach?${q}`, { method: "POST", headers: { "content-type": "application/octet-stream" }, body: file });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error ?? `HTTP ${r.status}`);
    return data;
  },
  /** The frame of the edit at t, as a PNG (frame markup). */
  frame: async (time: number): Promise<Blob> => {
    const r = await fetch(`/api/frame?t=${encodeURIComponent(String(time))}`);
    if (!r.ok) throw new Error(((await r.json().catch(() => ({}))) as { error?: string }).error ?? `HTTP ${r.status}`);
    return await r.blob();
  },
  chatStop: () => req<{ ok: true }>("POST", "/api/chat/stop", {}),
  chatConfig: (o: { model?: string; effort?: string; agent?: AgentId }) => req<ChatState>("POST", "/api/chat/config", o),
  /** Starts the chosen assistant ahead of the first message (to list its models). */
  chatPrepare: () => req<ChatState>("POST", "/api/chat/prepare", {}),
  chatReset: () => req<{ ok: true }>("DELETE", "/api/chat"),
  chatSessions: (scope: "project" | "all") => req<ChatSessionInfo[]>("GET", `/api/chat/sessions?scope=${scope}`),
  chatOpen: (id: string, dir?: string) => req<ChatState>("POST", "/api/chat/sessions/open", { id, dir }),
  chatContinue: (id: string, agent: AgentId, dir?: string) => req<ChatState>("POST", "/api/chat/sessions/continue", { id, agent, dir }),
  chatDelete: (id: string) => req<ChatState>("POST", "/api/chat/sessions/delete", { id }),
  chatScreen: (screen: ChatScreen) => req<ChatState>("POST", "/api/chat/screen", { screen }),
  importPaths: (paths: string[]) => req<{ ids: string[] }>("POST", "/api/assets", { paths }),
  /** Points a missing asset at the file the person found; `also`: the other missing ones linked from the same folder. */
  relinkAsset: (assetId: string, path: string) => req<{ id: string; also: string[] }>("POST", `/api/assets/${encodeURIComponent(assetId)}/relink`, { path }),
  importAnimation: (path: string) => req<{ ids: string[]; folder: string }>("POST", "/api/animations/import", { path }),
  assetFiles: (id: string) => req<{ folder: string; entry: string; own: boolean; files: { path: string; size: number }[]; problems: string[] }>("GET", `/api/assets/${encodeURIComponent(id)}/files`),
  listDir: (path?: string) =>
    req<FsListing>("GET", `/api/fs${path ? `?path=${encodeURIComponent(path)}` : ""}`),
  upload: async (file: File, onProgress?: (f: number) => void): Promise<{ ids: string[] }> =>
    new Promise((resolve, reject) => {
      const x = new XMLHttpRequest();
      x.open("POST", `/api/upload?name=${encodeURIComponent(file.name)}`);
      x.setRequestHeader("content-type", "application/octet-stream");
      x.upload.onprogress = (e) => e.lengthComputable && onProgress?.(e.loaded / e.total);
      x.onload = () => {
        const data = JSON.parse(x.responseText || "{}");
        if (x.status >= 400) reject(new Error(data.error ?? `HTTP ${x.status}`));
        else resolve(data);
      };
      x.onerror = () => reject(new Error(t("api.uploadFailed")));
      x.send(file);
    }),
};

export interface FsListing {
  path: string;
  sep: string;
  parent: string | null;
  dirs: string[];
  files: { name: string; size: number }[];
  places: { label: string; path: string }[];
}

/** Subscribes to server events; reconnects automatically. */
export function connectEvents(onEvent: (e: ServerEvent) => void, onStatus: (connected: boolean) => void): () => void {
  let ws: WebSocket | null = null;
  let stopped = false;
  let retry = 500;
  const open = () => {
    const proto = location.protocol === "https:" ? "wss" : "ws";
    ws = new WebSocket(`${proto}://${location.host}/api/events`);
    ws.onopen = () => {
      retry = 500;
      onStatus(true);
    };
    ws.onmessage = (m) => onEvent(JSON.parse(m.data as string) as ServerEvent);
    ws.onclose = () => {
      onStatus(false);
      if (!stopped) setTimeout(open, (retry = Math.min(retry * 2, 5000)));
    };
  };
  open();
  return () => {
    stopped = true;
    ws?.close();
  };
}

/**
 * Fetches a file's loudness envelope and sets it on its entry of `scripts`
 * (the one there when it arrives): the Text screen's cuts then land where it
 * is quiet. Until then (or with none) they fall back to the word times.
 */
export async function withEnvelope(scripts: ScriptSources, assetId: string): Promise<void> {
  const e = await api.envelope(assetId).catch(() => null);
  const cur = scripts.get(assetId);
  if (e && cur) cur.envelope = e;
}
