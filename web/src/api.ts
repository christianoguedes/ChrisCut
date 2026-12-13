/** Talks to the local server (HTTP + WebSocket). */
import type { EditorState, ProjectInput, SubtitleStyle } from "../../src/schema/project.js";
import type {
  CatalogQuery,
  CatalogResult,
  ChatContext,
  ChatSessionInfo,
  ChatState,
  ChatScreen,
  EditorSaved,
  JobSummary,
  ProjectSnapshot,
  SaveAck,
  RecursoCategory,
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
  TranscribeEngine,
  TranscribeEngines,
  WhisperModelStatus,
} from "../../src/server/types.js";
import type { TranscriptBundle } from "../../src/core/transcript.js";
import { t } from "../../src/i18n/index.js";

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
  issues?: { path: string; message: string }[];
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
    const err: SaveConflict = new Error(msg || `HTTP ${r.status}`);
    if (r.status === 409) err.conflict = (data as { details?: SaveConflict["conflict"] }).details;
    throw err;
  }
  return data as T;
}

/**
 * Names this page to the server: its saves are answered in the request and
 * not sent back to it over the WebSocket as well.
 */
const CLIENT = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

export const api = {
  project: () => req<ProjectSnapshot & { fonts: string[] }>("GET", "/api/project"),
  /**
   * Saves the whole project. `base`: content key of the version this edit
   * started from (see core/content-key.ts). The answer has no project when
   * the server stored it as sent; a snapshot comes back when it kept a newer
   * project file and took only the editor state.
   */
  saveProject: (p: ProjectInput, base?: string) =>
    req<SaveAck | (ProjectSnapshot & { fonts?: string[] })>("PUT", "/api/project", p, { "x-chris-client": CLIENT, ...(base ? { "x-chris-base": base } : {}) }),
  /** Saves the editor state alone (playhead, selection, zoom…): the project is not sent. */
  saveEditor: (editor: EditorState | null, base: string) => req<EditorSaved>("PUT", "/api/editor", { editor }, { "x-chris-client": CLIENT, "x-chris-base": base }),
  render: (r: RenderRequest) => req<JobSummary>("POST", "/api/render", r),
  renderDefaults: () => req<RenderDefaults>("GET", "/api/render/defaults"),
  jobs: () => req<JobSummary[]>("GET", "/api/jobs"),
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
  catalogDownload: (id: string, importToProject = false) => req<{ path: string; assetId?: string }>("POST", "/api/catalog/download", { id, import: importToProject }),
  openProject: (file: string) => req<ProjectSnapshot>("POST", "/api/project/open", { file }),
  /** Writes a custom caption animation's file into the project; the value for subtitles.style.custom comes back. */
  writeCaptionAnimation: (b: { name: string; code?: string; colors?: Record<string, { label: string; value: string }>; letters?: boolean }) =>
    req<{ custom: NonNullable<SubtitleStyle["custom"]> }>("POST", "/api/caption-animation", b),
  settings: () => req<SettingsView>("GET", "/api/settings"),
  acceleration: () => req<AccelerationView>("GET", "/api/settings/acceleration"),
  about: () => req<AboutView>("GET", "/api/about"),
  licenses: () => req<LicensesView>("GET", "/api/about/licenses"),
  saveSettings: (patch: Partial<Pick<SettingsView, "model" | "effort" | "recursosDir" | "proxySize" | "animationPreview" | "agentAuth" | "acceleration" | "agent" | "onboarded" | "locale" | "captionFont" | "captionStyle" | "transcribeEngine">> & { apiKey?: string | null }) =>
    req<SettingsView>("PUT", "/api/settings", patch),
  addElevenLabsKey: (key: string, label?: string) => req<SettingsView>("POST", "/api/settings/elevenlabs-keys", { key, label }),
  /** Keeps the key of the ELEVENLABS_API_KEY variable. */
  addElevenLabsEnvKey: () => req<SettingsView>("POST", "/api/settings/elevenlabs-keys", { fromEnv: true }),
  removeElevenLabsKey: (id: string) => req<SettingsView>("DELETE", `/api/settings/elevenlabs-keys/${encodeURIComponent(id)}`),
  orderElevenLabsKeys: (ids: string[]) => req<SettingsView>("PUT", "/api/settings/elevenlabs-keys/order", { ids }),
  testElevenLabsKey: (id: string) => req<{ ok: true; detail?: string }>("POST", `/api/settings/elevenlabs-keys/${encodeURIComponent(id)}/test`, {}),
  transcripts: () => req<TranscriptListItem[]>("GET", "/api/transcripts"),
  /** The transcript of an asset, or null when there is none yet. */
  transcript: async (assetId: string): Promise<TranscriptBundle | null> => {
    const r = await fetch(`/api/transcripts/${encodeURIComponent(assetId)}`);
    if (r.status === 404) return null;
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error((data as ApiError).error || `HTTP ${r.status}`);
    return data as TranscriptBundle;
  },
  transcribe: (assetId: string, o: { force?: boolean; language?: string; engine?: TranscribeEngine } = {}) => req<JobSummary>("POST", `/api/transcripts/${encodeURIComponent(assetId)}`, o),
  /** Which transcription engines can work right now (ElevenLabs key saved, Whisper model downloaded). */
  transcribeEngines: () => req<TranscribeEngines>("GET", "/api/transcribe/engines"),
  whisper: () => req<WhisperModelStatus>("GET", "/api/settings/whisper"),
  whisperDownload: () => req<WhisperModelStatus>("POST", "/api/settings/whisper/download", {}),
  whisperCancel: () => req<WhisperModelStatus>("DELETE", "/api/settings/whisper/download"),
  whisperRemove: () => req<WhisperModelStatus>("DELETE", "/api/settings/whisper"),
  analyzeTranscript: (assetId: string, instructions?: string) =>
    req<JobSummary>("POST", `/api/transcripts/${encodeURIComponent(assetId)}/analyze`, { instructions: instructions || undefined }),
  checkKey: (apiKey?: string) => req<{ ok: true }>("POST", "/api/settings/check-key", { apiKey }),
  chat: () => req<ChatState>("GET", "/api/chat"),
  chatPermission: (id: string, allow: boolean) => req<{ ok: true }>("POST", "/api/chat/permission", { id, allow }),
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
  chatSend: (text: string, context: ChatContext, files: string[] = []) => req<{ ok: true }>("POST", "/api/chat", { text, context, files }),
  chatAttach: async (file: File): Promise<{ path: string; name: string; size: number }> => {
    const r = await fetch(`/api/chat/attach?name=${encodeURIComponent(file.name)}`, { method: "POST", headers: { "content-type": "application/octet-stream" }, body: file });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error ?? `HTTP ${r.status}`);
    return data;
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
    ws = new WebSocket(`${proto}://${location.host}/api/events?client=${CLIENT}`);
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
