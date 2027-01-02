/**
 * Local server: holds the open project, serves media (originals and proxies,
 * with HTTP range support for <video>), runs proxy/render jobs and pushes
 * events over WebSocket. The browser UI (phase 2) and agents talk to it.
 *
 * HTTP API (JSON):
 *   GET  /api/health
 *   GET  /api/schema                      JSON Schema of the project file
 *   GET  /api/project                     { file, project, timeline, media }
 *   PUT  /api/project                     replace the whole project (validated, saved)
 *   POST /api/project/open   {file}       open another project (.chris, legacy project.json, or its folder)
 *   POST /api/project/derive {name, project}   write a new project file next to this one ("<name>.chris", " 2"… when taken),
 *                                         validated, not opened → {file} (see project-derive.ts)
 *   POST /api/caption-animation {name, code?, colors?, letters?}   write a custom caption animation's file → {custom} (the editor sets the style)
 *   POST /api/assets         {path|paths, id?}  import media files by path (probe + proxy)
 *   POST /api/upload?name=   raw bytes    copy an uploaded file to <project>/media and import it
 *                                         (an animation script goes to <project>/<animations>/<name>/, checked first)
 *   POST /api/animations/import {path}    an animation script or folder on this computer → <animations>/<name>/
 *   GET  /api/assets/:id/files            the files of an animation's folder, and what is wrong with it
 *   POST /api/chat/attach?name=&replace=  raw bytes copy a file attached to a chat message to <project>/<attachments> (app's language);
 *                                         replace= an attachment's path: write over it (a picture edited again before sending)
 *   GET  /api/chat/file?path=             a picture of the attachments folder (thumbnails of the chat; nothing outside that folder)
 *   GET  /api/frame?t=                    PNG of the edit at t (draft still; frame markup)
 *   POST /api/freeze         {clipId, t}  freeze frame: a still of the video's frame at t put at a cut → {assetId, clipId} (freeze-frame.ts)
 *   GET  /api/fs?path=                    list folders/media files (import without copying)
 *   POST /api/assets/:id/relink {path}      a missing file found again: the asset points at it; the other missing ones of that folder too → {id, also}
 *   GET  /media/:assetId?variant=proxy|original
 *   GET  /media/:assetId/sound/:index        a sound inside a HyperFrames animation
 *   GET  /fonts/:file                     fonts from <project>/fonts (used by the preview)
 *   GET  /api/jobs | /api/jobs/:id
 *   GET  /api/jobs/:id/output             the rendered file of a finished render job
 *   POST /api/jobs/:id/cancel
 *   POST /api/render         {output?, draft?, range?: {start, end}, performance?: "max"|"balanced"}
 *   GET  /api/render/defaults             default output files {final, draft, sep}
 *   POST /api/export/plan {options} | POST /api/export {dest, folderName?, options}   export the project (see export-project.ts)
 *   GET  /api/recursos                    reusable media folder (transitions, logos, intros/outros, music)
 *   GET  /api/recursos/file?path=         a file from it (range support)
 *   POST /api/recursos/add {category, paths} | /api/recursos/upload?category=&name= | /api/recursos/from-asset {assetId, category}
 *   POST /api/recursos/import {path}      add a recurso to the project → {assetId}
 *   DELETE /api/recursos?path=
 *   GET  /api/catalog/search?provider=incompetech|openverse&q=&genre=&mood=&length=&commercial=&sort=&page=&kind=music|effects
 *   GET  /api/catalog/preview?id=         stream a track before downloading (range support)
 *   POST /api/catalog/download {id, category?}  save a track into the resources music (or sound effects) folder
 *   GET  /api/sounds                      {hasKey}: sounds made to order (ElevenLabs) can be asked for
 *   POST /api/sounds/effect {text, seconds?, take?}                  make a sound effect (each request paid once)
 *   POST /api/sounds/music  {prompt, seconds?, instrumental?, take?} make a piece of music
 *   GET  /api/chat                        chat state (items, model, effort, options)
 *   POST /api/chat           {text, context?, files?, autoEdit?}   send a message to Claude (answer arrives over WS);
 *                                         autoEdit: the Auto edit card's options (the server writes the <auto-edit> block)
 *   POST /api/chat/stop | /api/chat/config {model?, effort?, agent?} | /api/chat/prepare | DELETE /api/chat (new conversation)
 *   GET  /api/chat/sessions?scope=project|all   saved conversations (history)
 *   POST /api/chat/sessions/open {id, dir?} | /continue {id, agent, dir?} | /delete {id}
 *   POST /api/chat/screen {screen: "timeline"|"text"|"journey"}   the panel moved: that screen's last conversation (a new one the first time in "text")
 *   GET  /api/agents · POST /api/agents/:id/install | /login … (agents-routes.ts) · POST /mcp/editor (editor tools for ACP agents)
 *   GET | PUT /api/settings/external-mcp {enabled?, port?} · POST /api/settings/external-mcp/token   the editor's tools for programs outside it (external-mcp.ts)
 *   GET/PUT /api/settings · POST /api/settings/check-key · GET /api/settings/acceleration (GPU found)
 *   POST /api/settings/elevenlabs-keys {key, label?} | DELETE /api/settings/elevenlabs-keys/:id
 *   PUT  /api/settings/elevenlabs-keys/order {ids} | POST /api/settings/elevenlabs-keys/:id/test
 *   GET  /api/transcripts | /api/transcripts/:assetId · POST /api/transcripts/:assetId {force?, language?}
 *   POST /api/transcripts/:assetId/analyze {instructions?}   (see transcribe.ts)
 *   DELETE /api/transcripts/:assetId/job  {canceled} stop the file's transcription or analysis
 *   POST /api/text-ai/passages {assetId, instructions?, job?} | /summary {targetSeconds, instructions?, revision?, job?}
 *        | /keywords {revision?, job?} | /highlights {revision?, count?, job?} | /translate {language, items?, job?}
 *                                         the Text workspace's AI jobs; each answers when its job ends (see text-ai.ts)
 *   GET  /api/text-ai/revision            {revision} of the script · GET /api/text-ai/:job  a job's state and result
 *   GET  /api/tts/sample/:voiceId · GET /tts/:file
 *                                         a voice's sample and a generated narration, played in the chat (see tts.ts)
 *   DELETE /api/text-ai/:job              {canceled: n} by job id or by kind
 *   GET  /api/sequence/:assetId · POST /api/sequence/:assetId/op {hash, op} · PUT /api/sequence/:assetId {hash, text}
 *                                         HyperFrames composition as a sequence: read the model, edit the HTML (see sequence.ts)
 *   /api/drive/*                          Google Drive: connect, browse, import; export with options.drive (see google-drive.ts)
 *   WS   /api/events                      {type: "project"|"job"|"transcript"|"text-ai"|"background", ...}
 *   GET  /api/background · POST {paused?, onBattery?}   the background lane (background-lane.ts)
 *   GET  /api/cache · POST /api/cache/clean {kinds, all?}   the project's cache by kind (cache-usage.ts)
 *   GET  /api/auto-edit · POST /api/auto-edit/undo      the auto edit's run and its undo (auto-edit.ts)
 */
import { localizedPath, localizedPaths } from "./localized-paths.js";
import { customCaptionFile, CustomCaptionError, readCustomCaption, writeCustomCaption } from "../core/caption-custom-file.js";
import { randomUUID } from "node:crypto";
import { bundledAssetsDir, gsapFile } from "../render/captions.js";
import express, { type NextFunction, type Request, type Response } from "express";
import { createServer, type Server } from "node:http";
import { createWriteStream, existsSync, readdirSync, readFileSync, watch, type FSWatcher } from "node:fs";
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer, WebSocket } from "ws";
import { ProbeCache, type MediaInfo } from "../core/probe.js";
import { contentKey } from "../core/content-key.js";
import { ensureWaveform } from "../core/waveform.js";
import { assetIdFor, assetPath, loadProject, portablePath, saveProject, type LoadedProject } from "../core/project-io.js";
import { CACHE_DIR, ensureProxy, hasProxy, proxyPath, setProxyShortSide } from "../core/proxy.js";
import { resolveTimeline } from "../core/timeline.js";
import { APP_RELEASES_URL, isDocVersionError } from "../schema/doc-version.js";
import { safeFileName } from "../core/export-plan.js";
import { folderName } from "../core/folder-names.js";
import { frameSize, isAnimationAsset, parseProject, ProjectValidationError, projectJsonSchema, type Project } from "../schema/project.js";
import { render } from "../render/render.js";
import { placeRecurso } from "../core/place-recurso.js";
import { addClip, addTrack, lengthOf as clipLength, type Sources } from "../core/edit.js";
import { CatalogError, MusicCatalog } from "./catalog.js";
import { CHAT_MODELS, ChatSession, type AgentQuery } from "./chat.js";
import type { ScriptSources } from "../core/script.js";
import { agentEnv, bundledClaudeExecutable, hyperframesCli, nodeRuntime, writeShims } from "./claude-code.js";
import { memoryFiles, readMemory, readMemoryWithIds, writeMemory } from "./memory.js";
import { parseMemory } from "../core/memory.js";
import { visualLogForModel } from "../core/visual-log.js";
import { Memories, registerMemoryItemRoutes } from "./memory-tools.js";
import { MemoryReflection } from "./memory-reflect.js";
import { EditDigests, registerDigestRoutes } from "./edit-digest.js";
import type { FactsKnown } from "../core/edit-digest.js";
import { learningFile, LearningStore, registerLearningRoutes } from "./learning.js";
import { candidateLines } from "../core/learning.js";
import { BUILTIN_SKILLS } from "./agent-skills.js";
import type { VisionQuery as ReflectQuery } from "./visual-log-ai.js";
import { describeMoment, describeRange, findPhrase } from "../core/describe-moment.js";
import { frameMarksBlock, type FrameMarksInput } from "../core/markup-block.js";
import { frameShotName, MarksSchema, SizeSchema, type Mark } from "../core/markup.js";
import { compositionFingerprint, isHyperframesPath, setHyperframesRunner } from "../core/hyperframes.js";
import { disposeRemotionBuilds, remotionKit as installedKit, isRemotionPath, markerEntry, readMarker, remotionMarkerFile, serveAnimationFile, serveVendorFile, setRemotionBrowser } from "../core/remotion.js";
import { applyRemotion, registerRemotionRoutes } from "./remotion-routes.js";
import { RemotionKit, type RemotionKitOptions } from "./remotion-kit.js";
import { AgentSkills, hyperframesSkillsDir } from "./agent-skills.js";
import { liveFontCss } from "../core/hf-fonts.js";
import { injectLive, resolveInside, runtimeFile } from "../core/hf-live.js";
import { EDITING_TTL_MS, IDLE_RENDER_MS, idleRenderDecision, type IdleRenderItem } from "../core/render-policy.js";
import { netFetch } from "./net.js";
import type { ElevenFetch } from "./elevenlabs.js";
import { registerTranscriptRoutes, TranscriptError, Transcripts } from "./transcribe.js";
import { registerTextAiRoutes } from "./text-ai.js";
import { BackgroundLane } from "./background-lane.js";
import { registerCacheRoutes } from "./cache-usage.js";
import { proxyPlan } from "./proxy-order.js";
import type { ChatExtension } from "./chat-extensions.js";
import { AutoEdit, registerAutoEditRoutes } from "./auto-edit.js";
import { likelyMusic, parseAutoEditOptions } from "../core/auto-edit.js";
import { musicCheckOf } from "./music-check.js";
import { registerDeriveRoute } from "./project-derive.js";
import { registerWhisperRoutes, whisperModelDir, whisperModelFor, type WhisperModelOptions } from "./whisper.js";
import { registerVoiceRoutes, Voices } from "./voice.js";
import { Cutouts, registerCutoutRoutes } from "./cutout.js";
import { Reversals, registerReversedRoutes } from "./reversed.js";
import { Reframes, registerReframeRoutes } from "./reframe.js";
import { reframeChatExtension, speakerCheckFor } from "./reframe-chat.js";
import { Multicams, registerMulticamRoutes } from "./multicam.js";
import type { ReframeDetector } from "../core/reframe-analyze.js";
import { SpeechIndex } from "./speech.js";
import { Envelopes, registerEnvelopeRoutes, type EnvelopeHost } from "./envelope.js";
import { registerVisualLogRoutes, VisualLogs } from "./visual-log.js";
import { Journey, JourneyError, registerJourneyRoutes } from "./journey.js";
import { visualLogDescriber, type VisionQuery } from "./visual-log-ai.js";
import { defaultRecursosDir, Recursos, RecursosError } from "./recursos.js";
import { registerSoundsRoutes, Sounds } from "./sounds.js";
import { defaultSettingsDir, UserSettings } from "./settings.js";
import { registerTtsRoutes, Tts } from "./tts.js";
import { AnimationVersions, registerAnimationVersionRoutes } from "./animation-versions.js";
import { analyzeBeats, beatsExtension, beatsOf } from "./beats.js";
import { Loudness } from "./loudness.js";
import { LutError, readLut, saveLut } from "./luts.js";
import { LOUDNESS_TARGET, type LoudnessMeasure } from "../core/loudness.js";
import { BEAT_MIN_CONFIDENCE } from "../core/beats.js";
import { capabilitiesExtension } from "./capabilities.js";
import { narrationExtension } from "./narration.js";
import { FreezeError, FreezeFrames } from "./freeze-frame.js";
import { shiftExtension } from "./shift.js";
import { JobQueue, type Job } from "./jobs.js";
import { registerAppUpdateRoutes, type AppUpdater } from "./app-update.js";
import { APP_VERSION } from "./version.js";
import { registerExportRoutes } from "./export-project.js";
import { AnimationImportError, checkAnimationFolder, importAnimationFile, importAnimationFolder, importAnimationScript, isAnimationScript, MAX_SCRIPT_BYTES } from "./animation-import.js";
import { registerAboutRoutes } from "./about.js";
import { AgentManager, type AgentManagerOptions } from "./agents.js";
import { registerAgentRoutes } from "./agents-routes.js";
import { registerSettingsRoutes } from "./settings-routes.js";
import { ExternalMcp } from "./external-mcp.js";
import { RenderShare } from "./render-share.js";
import { reframeModelDir, reframeModelFor, registerReframeModelRoutes, type ReframeModelOptions } from "./reframe-model.js";
import { footageModelDir, footageModelFor, registerFootageModelRoutes, type FootageModelOptions } from "./footage-model.js";
import { meaningModelDir, meaningModelFor, registerMeaningModelRoutes, type MeaningModelOptions } from "./meaning-model.js";
import { faceModelDir, faceModelFor, registerFaceModelRoutes, type FaceModelOptions } from "./face-model.js";
import type { MouthReaderFactory } from "../core/reframe-face.js";
import { speechFromSpans, speechFromWords, SPEAKER_CHECK_MAX } from "../core/reframe-speaker.js";
import { z } from "zod";
import { speechOf } from "../core/speech.js";
import { Footage, footageChatExtension, registerFootageRoutes, type FootageHost } from "./footage.js";
import { Meaning, type MeaningHost } from "./meaning.js";
import { registerScreenTextModelRoutes, screenTextModelDir, screenTextModelFor, type ScreenTextModelOptions } from "./screen-text-model.js";
import { ScreenText, screenTextChatExtension, type ScreenTextHost } from "./screen-text.js";
import { shownSegments } from "../core/screen-text.js";
import { followLocaleSetting } from "./locale.js";
import { registerSequenceRoutes } from "./sequence.js";
import { createDriveService, registerDriveRoutes, type DriveTuning } from "./google-drive.js";
import type { GoogleFetch } from "./google-oauth.js";
import type { CatalogQuery, ChatContext, JobSummary, MediaSummary, MemoryView, ProjectSnapshot, RenderDefaults, RenderRequest } from "./types.js";
import { cleanAdvanced, type RenderAdvanced } from "../core/render-format.js";
import { setAcceleration, setEncoderProbe, type EncoderProbe } from "../core/gpu.js";
import { isPerformanceMode, type PerformanceMode } from "../core/performance.js";
import { getLocale, t } from "../i18n/index.js";

/** The background lane works once the person has been quiet this long (ms). */
const BACKGROUND_IDLE_MS = 4000;

/** Built browser UI (vite build → dist/web). */
const WEB_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "dist", "web");
const FONT_EXT = /\.(ttf|otf)$/i;
/** Folders inside an animation whose changes do not change it (renders, caches). */
const HF_IGNORED = new Set(["renders", ".hyperframes", ".chris-cache", "node_modules", ".git", "snapshots"]);
const MEDIA_EXT = /\.(mp4|mov|m4v|mkv|webm|avi|mts|m2ts|mxf|png|jpe?g|webp|bmp|gif|tiff?|wav|mp3|m4a|aac|flac|ogg)$/i;


/** Pictures the chat shows from the attachments folder, by extension. */
const PICTURE_TYPES: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp" };
/** One picture of a message the person drew on (frame markup), as the page sends it. */
const FrameMarksItem = z.object({
  file: z.string().min(1).max(1000),
  original: z.string().min(1).max(1000).optional(),
  time: z.number().finite().min(0).optional(),
  size: SizeSchema,
  marks: MarksSchema,
});

export interface ServerOptions {
  projectFile: string;
  port?: number;
  host?: string;
  /** Print the URL on start (default true). */
  log?: boolean;
  /** Replaces the Claude Code CLI (tests: a scripted agent). */
  agentQuery?: AgentQuery;
  /** Replaces the Claude Code sign-in check (tests). */
  agentAuthStatus?: () => Promise<{ loggedIn: boolean; authMethod?: string; email?: string; error?: string }>;
  /** Assistants: overrides for tests (fake registry, no system search…). */
  agents?: Partial<AgentManagerOptions>;
  /** Opens a URL in the user's browser (desktop app: the sign-in page). */
  openExternal?: (url: string) => void;
  /** PNG of the editor window, for the agent's screenshots (desktop app). */
  captureWindow?: () => Promise<Buffer>;
  /** Chrome used by HyperFrames renders (default: HYPERFRAMES_BROWSER_PATH, else HyperFrames downloads one). */
  hyperframesBrowser?: string;
  /**
   * Render HyperFrames animations to video in the background (default true). Tests that only
   * use the live sequence editor turn it off: the HyperFrames CLI renders one at a time per
   * machine, so their renders would make other test files wait or fail.
   */
  renderHyperframes?: boolean;
  /** Folder of reusable media (default: Documents/ChrisCut/Recursos). */
  recursosDir?: string;
  /** Remotion install: overrides for tests (fake registry, small package set). */
  remotionKit?: Partial<RemotionKitOptions>;
  /** The official Remotion skills when the kit is not installed (tests, development; else CHRISCUT_REMOTION_SKILLS). */
  remotionSkillsDir?: string;
  /** Replaces fetch for the music catalogs (tests). */
  catalogFetch?: typeof netFetch;
  /** User settings (default: loaded from the user's settings file). */
  settings?: UserSettings;
  /** Replaces fetch for ElevenLabs (tests: a fake API; never the real one). */
  elevenLabsFetch?: ElevenFetch;
  /** Local transcription model: overrides for tests (fake model server, small fake model; never the real one). */
  whisper?: Partial<WhisperModelOptions>;
  /** Auto reframe detector model: overrides for tests (fake model server, small fake model; never the real one). */
  reframeModel?: Partial<ReframeModelOptions>;
  /** Auto reframe: a fake detector instead of YOLOX (tests; the model file must still be there). */
  reframeDetector?: (modelPath: string) => ReframeDetector;
  /** Footage search model: overrides for tests (fake model server, small fake files; never the real ones). */
  footageModel?: Partial<FootageModelOptions>;
  /** Tests: the speech meaning model's download (a fake server, small files, an override folder). */
  meaningModel?: Partial<MeaningModelOptions>;
  /** The face model of auto reframe's "Who speaks": overrides for tests (fake model server, small fake files; never the real ones). */
  faceModel?: Partial<FaceModelOptions>;
  /** Auto reframe's "Who speaks": a scripted mouth reader instead of the face model (tests; the model's files must still be there). */
  reframeMouth?: MouthReaderFactory;
  /** Footage search: a fake embedder instead of SigLIP 2 (tests; the model's files must still be there). */
  footageEmbedder?: FootageHost["embedder"];
  /** Cuts that respect the sound: an asset's loudness envelope, instead of measuring the file (tests; undefined: none). */
  envelopeOf?: EnvelopeHost["envelopeOf"];
  /** How loud a file is ("Level volume"): tests script it. Default: ffmpeg's measurement. */
  loudnessOf?: (file: string, signal?: AbortSignal, progress?: (fraction: number) => void) => Promise<LoudnessMeasure>;
  /** Footage search: smaller batches, a partial index sooner, a shorter idle time (tests). */
  footageTuning?: FootageHost["tuning"];
  /** Search by meaning: a fake embedder instead of gte-multilingual-base (tests; the model's files must still be there). */
  meaningEmbedder?: MeaningHost["embedder"];
  /** Search by meaning: a partial index sooner, a shorter idle time (tests). */
  meaningTuning?: MeaningHost["tuning"];
  /** Tests: the download of the model that reads the text on screen (a fake server, small files, an override folder). */
  screenTextModel?: Partial<ScreenTextModelOptions>;
  /** The text on screen: a fake reader instead of PP-OCRv6 (tests; the model's files must still be there). */
  screenTextReader?: ScreenTextHost["reader"];
  /** The text on screen: a partial index sooner, a shorter idle time (tests). */
  screenTextTuning?: ScreenTextHost["tuning"];
  /** Replaces fetch for Google (OAuth and Drive; tests: a fake API, never the real one). */
  googleFetch?: GoogleFetch;
  /** Google Drive tuning (tests: small chunks, no backoff, import folder). */
  drive?: DriveTuning;
  /** Replaces the API key check (tests). */
  keyCheck?: (key: string, model: string) => Promise<void>;
  /** Running inside the desktop app. */
  desktop?: boolean;
  /** Folder with licenses.json and THIRD-PARTY-NOTICES.txt (default: dist/, see scripts/licenses.mjs). */
  aboutDir?: string;
  /** Longest wait (ms) for a quiet moment before rendering anyway (default MAX_WAIT_RENDER_MS). */
  maxWaitRenderMs?: number;
  /** Quiet time (ms) before animations are rendered in the background (default IDLE_RENDER_MS). */
  idleRenderMs?: number;
  /** How long after the person's last action the background lane waits before working (ms; default 4 s). */
  backgroundIdleMs?: number;
  /** Seconds of reversed preview made on each side of what a clip plays (tests; `REVERSE_MARGIN` otherwise). */
  reverseMargin?: number;
  /** Replaces the graphics card's test encode (tests: a fake GPU; see core/gpu.ts). */
  encoderProbe?: EncoderProbe;
  /**
   * Automatic visual logs (visual-log.ts). `query` replaces the Agent SDK for their one-shot
   * requests with images (tests: a scripted answer, never the real CLI) and `settleMs` the quiet
   * time before they are queued. Without `query` they are off when `agentQuery` is given or
   * CHRISCUT_VISUAL_LOG_AUTO=off (the tests), so no test ever reaches a real assistant.
   */
  visualLog?: { query?: VisionQuery; settleMs?: number };
  /**
   * The memory's reflection pass (memory-reflect.ts): `query` replaces the Agent SDK for its
   * one-shot request (tests: a scripted answer, never the real CLI). Without `query` it is off
   * when `agentQuery` is given or CHRISCUT_MEMORY_REFLECT=off (the tests).
   */
  memoryReflect?: { query?: ReflectQuery };
  /**
   * The edit digest (edit-digest.ts): given, it runs (`query` scripts its one-shot request,
   * `graceMs` the commit's wait for it). Without it the digest is off when `agentQuery` is given
   * or CHRISCUT_EDIT_DIGEST=off (the tests), so no test sees a `digest` it did not ask for.
   */
  editDigest?: { query?: VisionQuery; graceMs?: number; undoMs?: number };
  /** Edit with AI: scripts the plan request (tests); without it the plan is the deterministic one when CHRISCUT_JOURNEY_AI=off. */
  journeyPlan?: { query?: VisionQuery };
  /** Tests: says whether a sound file is music (default: listened to, music-check.ts; CHRISCUT_MUSIC_CHECK=off: never). */
  musicCheck?: (assetId: string) => Promise<boolean>;
  /** The desktop app's updater (app-update.ts): its routes and the `app-update` event. Without it the routes answer "not supported". */
  appUpdate?: AppUpdater;
}

export interface RunningServer {
  url: string;
  server: Server;
  /** The background lane (tests queue a task to see it hold and resume). */
  lane: BackgroundLane;
  /** A render or an export runs or waits (the app's update waits for it). */
  busy: () => boolean;
  close: () => Promise<void>;
}

class HttpError extends Error {
  constructor(public status: number, message: string, public details?: unknown) {
    super(message);
  }
}

/** The schema's `render.output` when the project never chose one. */
const RENDER_OUTPUT_DEFAULT = "out/render.mp4";

/**
 * The file names the render window suggests: the project's own `render.output` when it
 * chose one; else the project's name ("My trip.mp4", and "My trip - draft.mp4" for a
 * draft), so the files of several projects are told apart. A project with no usable
 * name keeps `render.mp4` and `draft.mp4`.
 */
export function renderDefaults(dir: string, project: Project): RenderDefaults {
  const stem = safeFileName(project.name ?? "", "");
  const chosen = project.render.output.replace(/\\/g, "/") !== RENDER_OUTPUT_DEFAULT;
  return {
    final: chosen || !stem ? path.resolve(dir, project.render.output) : path.resolve(dir, "out", `${stem}.mp4`),
    draft: path.resolve(dir, "out", stem ? `${stem} - ${folderName("renderDraft")}.mp4` : "draft.mp4"),
    sep: path.sep,
  };
}

export async function startServer(opts: ServerOptions): Promise<RunningServer> {
  const probes = new ProbeCache();
  const jobs = new JobQueue(2);
  let lp: LoadedProject = await loadProject(opts.projectFile);
  let media = new Map<string, MediaInfo>();
  const proxyJobs = new Map<string, Job>(); // asset path → running proxy job
  let watcher: FSWatcher | undefined;
  const settings = opts.settings ?? (await new UserSettings().load());
  followLocaleSetting(settings);
  setProxyShortSide(settings.value.proxySize);
  setAcceleration(settings.value.acceleration);
  if (opts.encoderProbe) setEncoderProbe(opts.encoderProbe);
  // Commands the agent's shell gets (hyperframes, node), and how HyperFrames renders run.
  const binDir = path.join(path.dirname(settings.file), "bin");
  await writeShims(binDir).catch(() => {});
  const browserPath = opts.hyperframesBrowser ?? process.env.HYPERFRAMES_BROWSER_PATH;
  const envFor = () => agentEnv({ binDir, browserPath, apiKey: settings.value.agentAuth === "apiKey" ? settings.apiKey : null });
  const agents = new AgentManager({
    dir: path.join(path.dirname(settings.file), "agentes"),
    savedKey: (p) => (p === "anthropic" ? (settings.apiKey ?? undefined) : settings.agentKey(p)),
    claudeKeyActive: () => settings.value.agentAuth === "apiKey",
    ...opts.agents,
  });
  await agents.locate("claude");
  /** Claude Code: the downloaded or installed one (in development, the SDK's own package as a fallback). */
  const claudeExe = () => agents.claudeExecutable() ?? bundledClaudeExecutable();
  setHyperframesRunner({ command: nodeRuntime().command, args: [hyperframesCli()], env: { ...envFor(), ...nodeRuntime().env } });
  // Remotion: installed by the user (the kit), with the license they declared; renders use the same Chrome as HyperFrames.
  const remotionKit = new RemotionKit({ dir: path.join(path.dirname(settings.file), "remotion"), ...opts.remotionKit });
  applyRemotion(remotionKit, settings);
  // A kit installed before its skills came along gets them in the background (they also come on demand).
  if (remotionKit.root() && !remotionKit.skillsDir()) void remotionKit.ensureSkills().catch(() => {});
  const devSkills = () => opts.remotionSkillsDir ?? (process.env.CHRISCUT_REMOTION_SKILLS || null);
  /** Remotion is an option the user installs: the assistants only hear of it (prompt, skills) when it is there. */
  const remotionOn = () => !!remotionKit.root() || !!devSkills();
  const hfSkills = hyperframesSkillsDir();
  const agentSkills = new AgentSkills({
    official: () => {
      const rm = remotionOn() ? remotionKit.skillsDir() ?? devSkills() : null;
      return [...(hfSkills ? [{ dir: hfSkills, source: "hyperframes" as const }] : []), ...(rm ? [{ dir: rm, source: "remotion" as const }] : [])];
    },
    engines: () => ({ hyperframes: true, remotion: remotionOn() }),
  });
  setRemotionBrowser(browserPath ?? null);
  /** HyperFrames renders that failed (entry → message), shown on the clip. */
  const hfErrors = new Map<string, string>();
  const recursosDirFor = () => path.resolve(opts.recursosDir ?? settings.value.recursosDir ?? defaultRecursosDir());
  let recursos = new Recursos(recursosDirFor(), probes);
  let catalog = new MusicCatalog(path.join(recursos.dir, ".catalogo"), opts.catalogFetch);
  settings.on((s) => {
    setProxyShortSide(s.proxySize);
    setAcceleration(s.acceleration);
    if (recursosDirFor() !== recursos.dir) {
      recursos = new Recursos(recursosDirFor(), probes);
      catalog = new MusicCatalog(path.join(recursos.dir, ".catalogo"), opts.catalogFetch);
      broadcast({ type: "recursos" });
    }
    // New proxies use the new size; the preview keeps the old ones until they exist.
    queueProxies();
  });

  const app = express();
  app.use(express.json({ limit: "20mb" }));

  const wss = new WebSocketServer({ noServer: true });
  const broadcast = (msg: unknown) => {
    const data = JSON.stringify(msg);
    for (const c of wss.clients) if (c.readyState === WebSocket.OPEN) c.send(data);
  };
  /** The record of each edit (edit-digest.ts); made once the chat and the memories exist. */
  let digests: EditDigests | undefined;
  let journey: Journey | undefined;
  jobs.on("job", (job: Job) => {
    broadcast({ type: "job", job });
    if (job.type === "render" && (job.status === "done" || job.status === "error" || job.status === "canceled")) digests?.renderEnded(job.id, job.status);
  });

  // The background lane (background-lane.ts): work the app does on its own (the footage
  // index, the automatic visual log) gives way to the person's jobs, to battery and to a pause.
  let onBattery = false;
  /** Last user activity (UI playback, edits, clicks: POST /api/activity, PUT /api/project). */
  let lastActivity = Date.now();
  const touch = () => (lastActivity = Date.now());
  // The lane also waits for a quiet moment: its heaviest work (the footage index) runs a model on this
  // thread, a frame at a time, and each frame is a moment the app does not answer.
  const backgroundIdleMs = opts.backgroundIdleMs ?? (Number(process.env.CHRISCUT_BACKGROUND_IDLE_MS) >= 0 ? Number(process.env.CHRISCUT_BACKGROUND_IDLE_MS) : BACKGROUND_IDLE_MS);
  const lane = new BackgroundLane({
    busy: () => jobs.list().some((j) => !j.quiet && (j.status === "running" || j.status === "queued")) || Date.now() - lastActivity < backgroundIdleMs,
    onBattery: () => onBattery,
    allowBattery: () => settings.value.backgroundOnBattery,
    changed: () => broadcast({ type: "background", state: lane.state() }),
  });
  /** Tools the other features give the assistant (chat-extensions.ts); each feature pushes its own. */
  const chatExtensions: ChatExtension[] = [];
  /** The footage index and search (footage.ts), created further down, once the model and the transcripts exist. */
  let footage: Footage | undefined;
  /** The search by meaning (meaning.ts), created with the footage search. */
  let meaning: Meaning | undefined;
  /** The text on screen (screen-text.ts), created with the footage search. */
  let screenText: ScreenText | undefined;

  /** Why an asset could not be read (a Remotion animation without Remotion installed, a code error…). */
  let mediaErrors = new Map<string, string>();
  /**
   * Remotion animations whose code stopped compiling (asset id → why): the media keeps the
   * last version that worked (the preview and the export go on), the clip shows the warning.
   */
  let codeErrors = new Map<string, string>();
  // "Improve voice": cleaned sound of the clips that ask for it (voice.ts).
  const voices = new Voices({
    dir: () => lp.dir,
    project: () => lp.project,
    media: () => media,
    settings,
    jobs,
    fetch: opts.elevenLabsFetch ?? netFetch,
    changed: () => broadcast({ type: "project", reason: "voice", snapshot: snapshot() }),
  });
  registerVoiceRoutes(app, voices, () => lp.dir);
  // Text to speech: the assistant's narration tools, for an animation (chat.ts) and for the timeline (narration.ts).
  const tts = new Tts({ settings, fetch: opts.elevenLabsFetch ?? netFetch, projectDir: () => lp.dir });
  registerTtsRoutes(app, tts);
  // What the assistant changes in the animations' files: kept per turn, so Ctrl+Z brings the last version back (animation-versions.ts).
  const animVersions = new AnimationVersions({
    dir: () => lp.dir,
    folders: () => {
      const out: string[] = [];
      const root = localizedPath(lp.dir, "animations");
      if (existsSync(root))
        for (const e of readdirSync(root, { withFileTypes: true })) if (e.isDirectory() && !e.name.startsWith(".")) out.push(path.join(root, e.name));
      for (const a of lp.project.assets) {
        const entry = media.get(a.id)?.hyperframes?.entry;
        const d = entry ? path.dirname(entry) : "";
        const rel = d ? path.relative(lp.dir, d) : "";
        // Only a folder of its own inside the project (never the project folder itself).
        if (rel && !rel.startsWith("..") && !path.isAbsolute(rel)) out.push(d);
      }
      return out;
    },
    recorded: (version) => broadcast({ type: "animation-version", version }),
  });
  registerAnimationVersionRoutes(app, () => animVersions);
  // "Remove background": masks of the video clips that ask for it (cutout.ts).
  const cutouts = new Cutouts({
    dir: () => lp.dir,
    project: () => lp.project,
    media: () => media,
    jobs,
    changed: () => broadcast({ type: "project", reason: "cutout", snapshot: snapshot() }),
  });
  registerCutoutRoutes(app, cutouts, () => lp.dir);
  // Clips played in reverse: the reversed preview copy of each video they use (reversed.ts).
  const reversals = new Reversals({
    dir: () => lp.dir,
    project: () => lp.project,
    media: () => media,
    jobs,
    changed: () => broadcast({ type: "project", reason: "reversed", snapshot: snapshot() }),
    margin: opts.reverseMargin,
  });
  registerReversedRoutes(app, () => lp.dir);
  // Auto reframe: the analysis of a clip, then its keyframes (reframe.ts). The model is created with the settings below.
  const reframes = new Reframes({
    dir: () => lp.dir,
    project: () => lp.project,
    media: () => media,
    jobs,
    modelPath: () => reframeModel.file(),
    detector: opts.reframeDetector,
    faceModel: () => faceModel.files(),
    mouthReader: opts.reframeMouth,
    // "Who speaks": when someone speaks in the clip. The transcript's words (with the speaker ids of an
    // online one), else the voice detector (cached, or run now); the app never transcribes by itself here.
    speech: async (assetId, info, range) => {
      const bundle = await transcripts.read(assetId).catch(() => null);
      const words = bundle?.transcript?.words;
      if (words?.length) return speechFromWords(words, range);
      const spans = await speechOf(lp.dir, assetId, info, { detect: true }).catch(() => null);
      return spans ? speechFromSpans(spans, range) : [];
    },
    updateProject: (fn, reason) => updateProject(fn, reason),
    changed: () => broadcast({ type: "project", reason: "reframe", snapshot: snapshot() }),
  });
  registerReframeRoutes(app, reframes, () => lp.dir);
  chatExtensions.push(reframeChatExtension(reframes, { project: () => lp.project, jobs }));
  // Automatic multicamera: the cameras of a conversation lined up by their sound, the shots by who speaks (multicam.ts).
  const multicams = new Multicams({
    dir: () => lp.dir,
    project: () => lp.project,
    media: () => media,
    jobs,
    transcript: (assetId) => transcripts.read(assetId),
    modelPath: () => reframeModel.file(),
    detector: opts.reframeDetector,
    faceModel: () => faceModel.files(),
    mouthReader: opts.reframeMouth,
    updateProject: (fn, reason) => updateProject(fn, reason),
  });
  registerMulticamRoutes(app, multicams);
  chatExtensions.push(multicams.extension());
  // Loudness envelopes: every cut of speech lands where it is quiet (envelope.ts, core/cut-refine.ts).
  const envelopes = new Envelopes({
    dir: () => lp.dir,
    project: () => lp.project,
    media: () => media,
    envelopeOf: opts.envelopeOf,
    jobs,
    // A new envelope (of the voice): the transcript's words are tightened to it (read() does it once and stores it).
    ready: (assetId) => void transcripts.read(assetId).catch(() => undefined),
  });
  registerEnvelopeRoutes(app, envelopes, () => lp.project);
  // Automatic ducking: speech of the files that speak (speech.ts).
  const speechIndex = new SpeechIndex({
    dir: () => lp.dir,
    project: () => lp.project,
    media: () => media,
    jobs,
    changed: () => broadcast({ type: "project", reason: "speech", snapshot: snapshot() }),
  });

  // The visual log: what is seen in each file, made in the chat or on its own in the background lane (visual-log.ts).
  const visualLogs = new VisualLogs({
    dir: () => lp.dir,
    project: () => lp.project,
    media: () => media,
    settings,
    lane,
    transcript: (assetId) => transcripts.read(assetId),
    // What is already read on screen (never waits for a reading: the log does not depend on it).
    screenText: async (assetId) => {
      const read = await screenText?.lines(assetId);
      return read ? shownSegments(read.segments) : null;
    },
    describer:
      opts.visualLog?.query || (!opts.agentQuery && process.env.CHRISCUT_VISUAL_LOG_AUTO !== "off")
        ? visualLogDescriber({ settings, agents, claude: { query: opts.visualLog?.query, executable: claudeExe, env: envFor }, cwd: () => lp.dir })
        : undefined,
    changed: () => broadcast({ type: "project", reason: "visual-log", snapshot: snapshot() }),
    settleMs: opts.visualLog?.settleMs,
  });
  registerVisualLogRoutes(app, visualLogs);
  chatExtensions.push(visualLogs.extension());
  agents.onChange(() => visualLogs.kick());

  async function refreshMedia(): Promise<void> {
    const next = new Map<string, MediaInfo>();
    const errors = new Map<string, string>();
    const code = new Map<string, string>();
    for (const a of lp.project.assets) {
      try {
        next.set(a.id, await probes.get(assetPath(lp.dir, a.path)));
      } catch (e) {
        /* missing file: reported in the snapshot */
        if (a.type !== "remotion") continue;
        const last = media.get(a.id);
        if (last && installedKit()) {
          next.set(a.id, last);
          code.set(a.id, (e as Error).message);
        } else errors.set(a.id, (e as Error).message);
      }
    }
    media = next;
    mediaErrors = errors;
    codeErrors = code;
    queueProxies();
    await voices.sync().catch(() => {});
    await cutouts.sync().catch(() => {});
    await reversals.sync().catch(() => {});
    await reframes.sync().catch(() => {});
    await speechIndex.sync().catch(() => {});
    // Not awaited: it reads the files (fingerprints) and says when a state changes.
    void visualLogs.sync().catch(() => {});
    await footage?.sync().catch(() => {});
    void meaning?.sync().catch(() => {});
    void screenText?.sync().catch(() => {});
  }

  /** Queues the proxies that are missing, in a helpful order (proxy-order.ts); those of a large import leave room for the person's work. */
  function queueProxies(): void {
    const { order, gentle } = proxyPlan(lp.project, media, (m) => hasProxy(lp.dir, m));
    for (const info of order) queueProxy(info, gentle);
  }

  function queueProxy(info: MediaInfo, gentle = false): void {
    // Animations are rendered by the idle worker (idleTick), never right away.
    if (info.hyperframes) return void watchAnimations();
    const key = info.path;
    if (info.kind !== "video" || hasProxy(lp.dir, info) || proxyJobs.has(key)) return;
    const dir = lp.dir;
    const label = path.basename(info.path);
    const job = jobs.add("proxy", label, ({ progress, signal }) =>
      ensureProxy(dir, info, (f) => progress(f), signal, gentle ? { performance: "balanced" } : {})
        .finally(() => {
          proxyJobs.delete(key);
          broadcast({ type: "project", reason: "proxy", snapshot: snapshot() });
        }),
      // Queued by the app, not asked for: a render or a transcription the person starts goes first.
      { background: true },
    );
    proxyJobs.set(key, job);
  }

  /** HyperFrames animations change when the agent edits their files: look for that. */
  async function checkHyperframes(): Promise<void> {
    const assets = lp.project.assets.filter((a) => isAnimationAsset(a));
    if (!assets.length) return;
    let changed = false;
    for (const a of assets) {
      let failed = false;
      const info = await probes.get(assetPath(lp.dir, a.path)).catch((e: Error) => {
        failed = true;
        // A Remotion animation that failed (code error): changed when the message changes.
        if (a.type === "remotion" && (mediaErrors.get(a.id) ?? codeErrors.get(a.id)) !== e.message) changed = true;
        return undefined;
      });
      // Still failing the same way: it keeps its last good version.
      if (failed && a.type === "remotion") continue;
      if (codeErrors.has(a.id)) changed = true;
      const old = media.get(a.id);
      if (info?.hyperframes?.key !== old?.hyperframes?.key) changed = true;
    }
    if (changed) {
      await refreshMedia();
      broadcast({ type: "project", reason: "media", snapshot: snapshot() });
    }
  }
  let hfChecking = false;
  const hfTimer = setInterval(() => {
    if (hfChecking) return;
    hfChecking = true;
    void checkHyperframes()
      .catch(() => {})
      .finally(() => (hfChecking = false));
  }, 2500);

  // ---------------------------------------------------------------- animations: render when idle

  const idleMs = opts.idleRenderMs ?? IDLE_RENDER_MS;
  /** Animation whose sequence is open for editing (not rendered meanwhile): POST /api/activity {editing}. */
  let editingAnimation: { assetId: string; at: number } | null = null;
  /** When each missing render was first seen (the longest wait counts from there). */
  const missingSince = new Map<string, number>();
  /** The one animation render running in the background. */
  let idleJob: { key: string; job: Job; canceled?: boolean } | null = null;
  const hfRenderKey = (info: MediaInfo) => `${info.path}|${info.hyperframes!.key}`;
  const hfFailed = (info: MediaInfo) => !!hfErrors.get(info.path)?.startsWith(info.hyperframes!.key + "|");

  /** Animations of the project, in timeline order (what plays first renders first). */
  function hfMedia(): MediaInfo[] {
    const firstUse = (id: string) => Math.min(Infinity, ...lp.project.clips.filter((c) => c.asset === id).map((c) => c.start));
    const seen = new Set<string>();
    const out: MediaInfo[] = [];
    for (const a of [...lp.project.assets].sort((x, y) => firstUse(x.id) - firstUse(y.id))) {
      const m = media.get(a.id);
      // A version whose code no longer compiles is not rendered (its files are not that version any more).
      if (!m?.hyperframes || seen.has(hfRenderKey(m)) || codeErrors.has(a.id)) continue;
      seen.add(hfRenderKey(m));
      out.push(m);
    }
    return out;
  }

  function idleTick(): void {
    if (opts.renderHyperframes === false) return;
    const infos = hfMedia();
    const now = Date.now();
    const editingPath = editingAnimation && now - editingAnimation.at < EDITING_TTL_MS ? media.get(editingAnimation.assetId)?.path : undefined;
    const items: IdleRenderItem[] = infos.map((m) => {
      const key = hfRenderKey(m);
      const ready = hasProxy(lp.dir, m);
      if (!ready && !missingSince.has(key)) missingSince.set(key, now);
      return { key, ready, failed: hfFailed(m), editing: m.path === editingPath, since: missingSince.get(key) };
    });
    for (const k of missingSince.keys()) if (!items.some((i) => i.key === k && !i.ready)) missingSince.delete(k);
    const busy = jobs.list().some((j) => (j.type === "render" || j.type === "export") && (j.status === "running" || j.status === "queued"));
    const a = idleRenderDecision({ now, lastActivity, idleMs, maxWaitMs: opts.maxWaitRenderMs, mode: settings.value.animationPreview, running: idleJob?.key ?? null, busy, items });
    if (a.kind === "cancel" && idleJob && !idleJob.canceled) {
      idleJob.canceled = true;
      jobs.cancel(idleJob.job.id);
    }
    if (a.kind !== "start") return;
    const info = infos.find((m) => hfRenderKey(m) === a.key)!;
    const dir = lp.dir;
    const key = a.key;
    const job = jobs.add("proxy", t("server.jobAnimation", { name: path.basename(path.dirname(info.path)) }), ({ progress, signal }) =>
      // Lower priority: it keeps going while the person works, without competing with them.
      ensureProxy(dir, info, (f) => progress(f), signal, { performance: "balanced" })
        .then(() => {
          hfErrors.delete(info.path);
          // Its render is what the footage search indexes: look again now that it exists.
          void footage?.sync().catch(() => {});
        })
        .catch((e: Error) => {
          // Cancelled (new version, export, its sequence opened): not an error, it starts again later.
          if (!signal.aborted) hfErrors.set(info.path, `${info.hyperframes!.key}|${e.message}`);
          throw e;
        })
        .finally(() => {
          if (idleJob?.key === key) idleJob = null;
          broadcast({ type: "project", reason: "proxy", snapshot: snapshot() });
        }),
      // Its progress shows on the clip; the preview plays the animation live meanwhile.
      { quiet: true },
    );
    idleJob = { key, job };
    broadcast({ type: "project", reason: "proxy", snapshot: snapshot() });
  }
  const idleTimer = setInterval(idleTick, 250);

  /** One watcher per animation folder used in the project: any change invalidates its render at once. */
  const hfWatchers = new Map<string, FSWatcher>();
  let hfWatchTimer: NodeJS.Timeout | undefined;
  function watchAnimations(): void {
    const roots = new Set<string>();
    for (const a of lp.project.assets) {
      const m = media.get(a.id);
      if (m?.hyperframes) roots.add(path.dirname(m.hyperframes.entry));
    }
    for (const [root, w] of hfWatchers) {
      if (!roots.has(root)) {
        w.close();
        hfWatchers.delete(root);
      }
    }
    for (const root of roots) {
      if (hfWatchers.has(root)) continue;
      try {
        const w = watch(root, { recursive: true }, (_ev, name) => {
          const first = String(name ?? "").split(/[\\/]/)[0];
          if (HF_IGNORED.has(first)) return;
          clearTimeout(hfWatchTimer);
          hfWatchTimer = setTimeout(() => void checkHyperframes().catch(() => {}), 60);
        });
        w.on("error", () => {
          w.close();
          hfWatchers.delete(root);
        });
        hfWatchers.set(root, w);
      } catch {
        /* folder gone or no recursive watch here: the poll still notices */
      }
    }
  }

  function fontUrls(): string[] {
    const dir = path.join(lp.dir, "fonts");
    if (!existsSync(dir)) return [];
    return readdirSync(dir)
      .filter((f) => FONT_EXT.test(f))
      .map((f) => `/fonts/${encodeURIComponent(f)}`);
  }

  /** Order of the snapshots (ProjectSnapshot.seq): starts at the clock so a restarted server keeps counting up. */
  let snapshotSeq = Date.now() * 1000;
  function snapshot(): ProjectSnapshot & { fonts: string[] } {
    const mediaOut: Record<string, MediaSummary> = {};
    const missing: string[] = [];
    for (const a of lp.project.assets) {
      const m = media.get(a.id);
      if (!m) {
        missing.push(a.id);
        continue;
      }
      mediaOut[a.id] = {
        kind: m.kind,
        duration: m.duration,
        width: m.width,
        height: m.height,
        fps: m.fps,
        hasAudio: m.hasAudio,
        hdr: m.hdr,
        proxyReady: hasProxy(lp.dir, m),
        // An animation's URL changes with each render, so the preview reloads it.
        url: `/media/${encodeURIComponent(a.id)}${m.hyperframes ? `?hf=${m.hyperframes.key}` : ""}`,
        alpha: m.alpha,
        sounds: m.sounds?.map(({ file: _file, ...s }, i) => ({
          ...s,
          url: `/media/${encodeURIComponent(a.id)}/sound/${i}?hf=${m.hyperframes?.key ?? ""}`,
        })),
        hyperframes: m.hyperframes
          ? {
              status: hasProxy(lp.dir, m) ? "ready" : hfFailed(m) ? "error" : idleJob?.key === hfRenderKey(m) ? "rendering" : "pending",
              error: hfFailed(m) ? hfErrors.get(m.path)!.slice(m.hyperframes.key.length + 1) : undefined,
              key: m.hyperframes.key,
              live:
                m.hyperframes.engine === "remotion"
                  ? `/rm/${encodeURIComponent(a.id)}/page.html?mode=live&k=${m.hyperframes.key}`
                  : `/hf/${encodeURIComponent(a.id)}/${encodeURIComponent(path.basename(m.hyperframes.entry))}?k=${m.hyperframes.key}`,
              variables: m.hyperframes.variables,
              ...(codeErrors.has(a.id) ? { codeError: codeErrors.get(a.id) } : {}),
            }
          : undefined,
      };
    }
    let timeline: ProjectSnapshot["timeline"] = null;
    let error: string | undefined;
    {
      try {
        const tl = resolveTimeline(lp.project, media, { skipMissing: true });
        timeline = {
          width: tl.width,
          height: tl.height,
          fps: tl.fps,
          duration: tl.duration,
          warnings: tl.warnings,
          clips: tl.clips.map((c) => ({ id: c.clip.id, layer: c.layer, start: c.start, end: c.end })),
        };
      } catch (e) {
        error = (e as Error).message;
      }
    }
    const errs = Object.fromEntries([...mediaErrors].filter(([id]) => missing.includes(id)));
    const voice = voices.snapshot();
    const cutout = cutouts.snapshot();
    const reversed = reversals.snapshot();
    const reframe = reframes.snapshot();
    const visualLog = visualLogs.snapshot();
    const footageFiles = footage?.snapshot() ?? {};
    const meaningFiles = meaning?.snapshot() ?? {};
    const screenFiles = screenText?.snapshot() ?? {};
    return {
      seq: ++snapshotSeq,
      file: lp.file,
      project: lp.project,
      media: mediaOut,
      missing,
      ...(Object.keys(errs).length ? { mediaErrors: errs } : {}),
      timeline,
      error,
      ...(Object.keys(voice).length ? { voice } : {}),
      ...(Object.keys(cutout).length ? { cutout } : {}),
      ...(Object.keys(reversed).length ? { reversed } : {}),
      ...(Object.keys(reframe).length ? { reframe } : {}),
      ...(Object.keys(visualLog).length ? { visualLog } : {}),
      ...(Object.keys(footageFiles).length ? { footage: footageFiles } : {}),
      ...(Object.keys(meaningFiles).length ? { meaning: meaningFiles } : {}),
      ...(Object.keys(screenFiles).length ? { screenText: screenFiles } : {}),
      ...speechIndex.snapshot(),
      ...captionAnimationSnapshot(),
      fonts: fontUrls(),
    };
  }

  /**
   * The custom caption animation's code for the preview (checked, never run
   * here; it runs in the preview's captions page), and a watcher on its folder
   * so an edit of the file shows at once.
   */
  let captionWatch: { dir: string; w: FSWatcher } | null = null;
  function captionAnimationSnapshot(): Pick<ProjectSnapshot, "captionAnimation"> {
    const st = lp.project.subtitles.style;
    const file = st.custom ? customCaptionFile(lp.dir, st.custom.path) : null;
    const dir = file ? path.dirname(file) : "";
    if (captionWatch && captionWatch.dir !== dir) {
      captionWatch.w.close();
      captionWatch = null;
    }
    if (dir && !captionWatch && existsSync(dir)) {
      try {
        let timer: NodeJS.Timeout | undefined;
        const w = watch(dir, () => {
          clearTimeout(timer);
          timer = setTimeout(() => broadcast({ type: "project", reason: "caption-animation", snapshot: snapshot() }), 80);
        });
        w.on("error", () => {
          w.close();
          if (captionWatch?.w === w) captionWatch = null;
        });
        captionWatch = { dir, w };
      } catch {
        /* no watch here: the next snapshot still reads the file */
      }
    }
    // Also while another animation is in use: going back to the custom one is a change of the interface
    // alone, and its preview (and saving it as a default) needs the code at once.
    if (st.animation !== "custom" && !st.custom) return {};
    const r = readCustomCaption(lp.dir, st.custom);
    return { captionAnimation: { ...(st.custom ? { path: st.custom.path } : {}), ...r } };
  }

  /** The project file on disk failed to load (the UI keeps the last valid version). */
  let fileError = false;

  // Reading the project file from disk and writing it never overlap: a reload that
  // started before a save would otherwise bring the old version back.
  let lock: Promise<unknown> = Promise.resolve();
  function exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = lock.then(fn, fn);
    lock = run.catch(() => {});
    return run;
  }

  function setProject(next: unknown, reason: string): Promise<void> {
    return exclusive(() => writeProject(next, reason));
  }

  /**
   * Read-modify-write of the project: `fn` gets the current version (after
   * picking up any change on disk), so an agent's edit is never lost.
   */
  function updateProject(fn: (current: Project) => unknown, reason: string): Promise<void> {
    return exclusive(async () => {
      await syncFromDisk();
      await writeProject(fn(structuredClone(lp.project)), reason);
    });
  }

  async function writeProject(next: unknown, reason: string): Promise<void> {
    // The edit digest is the server's (written only with the reason "digest"): a save, the
    // assistant's patch, an undo or a restore never change or drop it.
    if (reason !== "digest" && next && typeof next === "object" && !Array.isArray(next)) next = { ...(next as object), digest: lp.project.digest };
    const project = await saveProject(lp.file, next as never);
    lp = { ...lp, project };
    if (fileError) {
      fileError = false;
      broadcast({ type: "file-error", message: null });
    }
    await refreshMedia();
    broadcast({ type: "project", reason, snapshot: snapshot() });
  }

  /**
   * Loads the project file if it changed on disk (an agent wrote it). Called by the
   * file watcher, and before every save so a save never overwrites a change the
   * watcher has not picked up yet.
   */
  async function syncFromDisk(): Promise<void> {
    const file = lp.file;
    let next: LoadedProject;
    try {
      next = await loadProject(file);
    } catch (e) {
      if (!existsSync(file) || file !== lp.file) return;
      if (!fileError) {
        fileError = true;
        const code = (e as { code?: unknown }).code;
        broadcast({ type: "file-error", message: (e as Error).message, ...(typeof code === "string" ? { code } : {}) });
      }
      return;
    }
    if (file !== lp.file) return;
    if (fileError) {
      fileError = false;
      broadcast({ type: "file-error", message: null });
    }
    if (JSON.stringify(next.project) === JSON.stringify(lp.project)) return;
    lp = next;
    await refreshMedia();
    broadcast({ type: "project", reason: "file-changed", snapshot: snapshot() });
  }

  function watchFile(): void {
    watcher?.close();
    // Agents may edit the project file directly: reload when it changes on disk.
    // Watch the FOLDER, not the file: atomic saves (temp file + rename, done by
    // us and by most editors) replace the file, which kills a file watcher.
    let timer: NodeJS.Timeout | undefined;
    const name = path.basename(lp.file);
    watcher = watch(lp.dir, (_event, changed) => {
      if (changed && changed.toString() !== name) return;
      clearTimeout(timer);
      timer = setTimeout(() => void exclusive(syncFromDisk), 150);
    });
  }

  const wrap =
    (fn: (req: Request, res: Response) => Promise<unknown>) => (req: Request, res: Response, next: NextFunction) =>
      fn(req, res).catch(next);

  if (existsSync(path.join(WEB_DIR, "index.html"))) {
    app.use(express.static(WEB_DIR, { index: "index.html" }));
  } else {
    app.get("/", (_req, res) => {
      res
        .type("text/plain")
        .send(`ChrisCut — local server\nproject: ${lp.file}\n\nThe interface has not been built: run "npm run build".\n`);
    });
  }
  // Fonts that come with the editor (Work Sans of the UFCAT subtitles), for the preview.
  app.get("/assets/fonts/:file", (req, res) => {
    const name = path.basename(String(req.params.file));
    const file = path.join(bundledAssetsDir(), "fonts", name);
    if (!/\.(ttf|otf|woff2?)$/i.test(name) || !existsSync(file)) {
      res.status(404).end();
      return;
    }
    res.setHeader("Cache-Control", "max-age=3600");
    res.sendFile(file, { dotfiles: "allow" });
  });
  app.get("/fonts/:file", (req, res) => {
    const name = path.basename(req.params.file);
    const file = path.join(lp.dir, "fonts", name);
    if (!FONT_EXT.test(name) || !existsSync(file)) res.status(404).end();
    else res.sendFile(file, { dotfiles: "allow" });
  });
  // ---- live compositions (same origin: the preview draws them with HTML-in-Canvas)
  app.get("/hf/_lib/runtime.js", (_req, res) => {
    res.setHeader("Cache-Control", "max-age=3600");
    res.type("text/javascript").sendFile(runtimeFile(), { dotfiles: "allow" });
  });
  app.get("/hf/_lib/gsap.min.js", (_req, res) => {
    res.setHeader("Cache-Control", "max-age=3600");
    res.type("text/javascript").sendFile(gsapFile(), { dotfiles: "allow" });
  });
  // The fonts the render embeds in the animation (core/hf-fonts.ts): the live page loads them before it draws.
  app.get(
    "/hf/_fonts/:assetId",
    wrap(async (req, res) => {
      const entry = lp.project.assets.some((a) => a.id === req.params.assetId && a.type === "hyperframes") ? media.get(String(req.params.assetId))?.hyperframes?.entry : undefined;
      if (!entry) throw new HttpError(404, t("server.unknownAnim"));
      res.setHeader("Cache-Control", "no-cache");
      res.type("text/css").send(await liveFontCss(entry, path.join(lp.dir, CACHE_DIR, "hyperframes", "fonts"), String(req.query.text ?? "")));
    }),
  );
  app.get(
    "/hf/:assetId/*rest",
    wrap(async (req, res) => {
      const asset = lp.project.assets.find((a) => a.id === req.params.assetId);
      const info = asset && media.get(asset.id);
      if (!asset || asset.type !== "hyperframes" || !info?.hyperframes) throw new HttpError(404, t("server.unknownAnim"));
      const root = path.dirname(info.hyperframes.entry);
      const rest = (req.params as unknown as { rest: string[] | string }).rest;
      const file = resolveInside(root, Array.isArray(rest) ? rest : String(rest).split("/"));
      if (!file || !existsSync(file) || !(await stat(file)).isFile()) throw new HttpError(404, t("server.notFound"));
      res.setHeader("Cache-Control", "no-cache");
      res.setHeader("X-Content-Type-Options", "nosniff");
      if (/\.html?$/i.test(file)) {
        // A clip's values of the composition's variables: ?vars={"nome":"Ana"} (clip.variables; the preview changes them later without a reload).
        let variables: Record<string, unknown> | undefined;
        if (typeof req.query.vars === "string") {
          try {
            const v = JSON.parse(req.query.vars) as unknown;
            if (v && typeof v === "object" && !Array.isArray(v)) variables = v as Record<string, unknown>;
          } catch {
            throw new HttpError(400, t("server.badVars"));
          }
        }
        res.type("html").send(injectLive(await readFile(file, "utf8"), { runtimeUrl: "/hf/_lib/runtime.js", variables, fontsUrl: `/hf/_fonts/${encodeURIComponent(asset.id)}${variables ? `?text=${encodeURIComponent([...new Set(JSON.stringify(variables))].join(""))}` : ""}` }));
        return;
      }
      res.sendFile(file, { dotfiles: "allow" });
    }),
  );
  // ---- Remotion animations: shared modules, then each animation's page, compiled module and public/ files
  app.get(
    "/rm/_v/:file",
    wrap(async (req, res) => {
      const out = await serveVendorFile(path.basename(String(req.params.file)));
      if (!out) throw new HttpError(404, t("server.notFound"));
      res.setHeader("Cache-Control", "max-age=3600");
      res.type(out.type).send(Buffer.from(out.body));
    }),
  );
  app.get(
    "/rm/:assetId/*rest",
    wrap(async (req, res) => {
      const asset = lp.project.assets.find((a) => a.id === req.params.assetId);
      if (!asset || asset.type !== "remotion") throw new HttpError(404, t("server.unknownAnim"));
      // From the asset itself, not the media info: that one drops the animation while its code does not compile.
      const info = media.get(asset.id);
      const marker = remotionMarkerFile(assetPath(lp.dir, asset.path));
      const m = await readMarker(marker).catch(() => null);
      if (!m) throw new HttpError(404, t("server.unknownAnim"));
      const raw = (req.params as unknown as { rest: string[] | string }).rest;
      const rest = Array.isArray(raw) ? raw.join("/") : String(raw);
      const query = new URLSearchParams(Object.entries(req.query).filter((e): e is [string, string] => typeof e[1] === "string"));
      // The folder's fingerprint now: right after an edit the page gets the new code before the media info catches up.
      const key = (await compositionFingerprint(marker)).key;
      const out = await serveAnimationFile({ marker, entry: markerEntry(marker, m), composition: info?.hyperframes?.composition ?? m.composition, key }, `/rm/${encodeURIComponent(asset.id)}/`, rest, query, "/rm/_v/", true);
      if (!out) throw new HttpError(404, t("server.notFound"));
      res.setHeader("Cache-Control", "no-cache");
      res.setHeader("X-Content-Type-Options", "nosniff");
      if ("file" in out) res.type(out.type).sendFile(out.file, { dotfiles: "allow" });
      else res.type(out.type).send(typeof out.body === "string" ? out.body : Buffer.from(out.body));
    }),
  );
  // ---- Remotion install and license (Settings › Remotion animations, onboarding)
  remotionKit.onChange(() => broadcast({ type: "remotion" }));
  registerRemotionRoutes(app, {
    kit: remotionKit,
    settings,
    onInstalled: async () => {
      await refreshMedia();
      broadcast({ type: "project", reason: "media", snapshot: snapshot() });
    },
  });

  /** The UI reports activity (playback, edits, clicks): animation renders wait for quiet. */
  app.post("/api/activity", (req, res) => {
    touch();
    const editing = (req.body as { editing?: unknown } | undefined)?.editing;
    if (typeof editing === "string" && editing) editingAnimation = { assetId: editing, at: Date.now() };
    else if (editing === null) editingAnimation = null;
    res.json({ ok: true });
  });

  app.get("/api/health", (_req, res) => {
    res.json({ ok: true });
  });
  app.get("/api/schema", (_req, res) => {
    res.json(projectJsonSchema());
  });
  app.get("/api/project", (_req, res) => {
    res.json(snapshot());
  });

  app.put(
    "/api/project",
    wrap((req, res) => exclusive(() => putProject(req, res))),
  );

  async function putProject(req: Request, res: Response): Promise<void> {
    // An edit (not just the playhead or the selection) counts as activity.
    try {
      if (contentKey(parseProject(req.body)) !== contentKey(lp.project)) touch();
    } catch {
      touch();
    }
    {
      await syncFromDisk();
      // The editor sends the content key of the version it edited from. If
      // the project file changed since (an agent), only its editor state (playhead,
      // marks, selection…) is taken; a content edit is refused with the current
      // project, so the agent's work is never overwritten.
      const base = req.get("x-chris-base");
      if (base && base !== contentKey(lp.project)) {
        const incoming = parseProject(req.body);
        if (contentKey(incoming) !== base) throw new HttpError(409, t("server.conflict"), snapshot());
        const merged = { ...lp.project, editor: incoming.editor };
        if (fileError) lp = { ...lp, project: merged };
        else await writeProject(merged, "put");
        res.json(snapshot());
        return;
      }
      if (fileError && base && contentKey(parseProject(req.body)) === base) {
        // The file on disk is broken (maybe being written): keep view-only changes in memory.
        lp = { ...lp, project: parseProject(req.body) };
        res.json(snapshot());
        return;
      }
      await writeProject(req.body, "put");
      res.json(snapshot());
    }
  }

  // A custom caption animation's file written into the project (the inspector's "apply my
  // default"): only the file; the editor then sets the style itself (one undo step).
  app.post(
    "/api/caption-animation",
    wrap(async (req, res) => {
      const b = (req.body ?? {}) as Record<string, unknown>;
      try {
        const custom = await writeCustomCaption(
          lp.dir,
          { name: String(b.name ?? ""), code: typeof b.code === "string" ? b.code : undefined, colors: b.colors as never, letters: b.letters === true },
          lp.project.subtitles.style.custom,
        );
        res.json({ custom });
      } catch (e) {
        if (e instanceof CustomCaptionError) throw new HttpError(400, e.message);
        throw e;
      }
    }),
  );

  app.post(
    "/api/project/open",
    wrap(async (req, res) => {
      const file = String(req.body?.file ?? "");
      if (!file) throw new HttpError(400, "missing `file`");
      lp = await loadProject(file);
      await refreshMedia();
      void chat.reopen();
      watchFile();
      broadcast({ type: "project", reason: "open", snapshot: snapshot() });
      // The auto edit card shows this project's last run, not the one of the project before.
      void autoEdit.reload().catch(() => {});
      void digests?.opened().catch(() => {});
      res.json(snapshot());
    }),
  );

  registerDeriveRoute(app, { dir: () => lp.dir });

  /** Adds files (already on disk) as assets. Returns their ids. */
  async function importFiles(files: string[]): Promise<string[]> {
    const infos: MediaInfo[] = [];
    for (const file of files) {
      if (!existsSync(file)) throw new HttpError(400, t("server.fileNotFound", { file: file }));
      infos.push(
        await probes.get(file).catch((e: Error) => {
          throw new HttpError(400, t("server.badMedia", { name: path.basename(file), reason: e.message.split("\n")[0] }));
        }),
      );
    }
    let ids: string[] = [];
    await updateProject((project) => {
      ids = addAssets(project, files, infos);
      return project;
    }, "asset-added");
    return ids;
  }

  const animType = (info: MediaInfo) => (info.hyperframes ? (info.hyperframes.engine === "remotion" ? "remotion" : "hyperframes") : undefined);

  /** Adds the files to `project.assets` (a file already there is not added twice). */
  function addAssets(project: Project, files: string[], infos: MediaInfo[]): string[] {
    const taken = new Set(project.assets.map((a) => a.id));
    const ids: string[] = [];
    for (let [i, file] of files.entries()) {
      const info = infos[i];
      // A HyperFrames folder is stored as its composition file.
      if (info.hyperframes) file = info.hyperframes.entry;
      const rel = portablePath(lp.dir, file);
      const existing = project.assets.find((a) => path.resolve(lp.dir, a.path) === path.resolve(file));
      if (existing) {
        ids.push(existing.id);
        continue;
      }
      const id = assetIdFor(file, taken);
      taken.add(id);
      const name = info.hyperframes ? path.basename(path.dirname(file)) : path.basename(file);
      project.assets.push({ id, type: animType(info) ?? info.kind, path: rel, name });
      ids.push(id);
    }
    return ids;
  }

  app.post(
    "/api/assets",
    wrap(async (req, res) => {
      const paths: string[] = Array.isArray(req.body?.paths) ? req.body.paths.map(String) : req.body?.path ? [String(req.body.path)] : [];
      if (!paths.length) throw new HttpError(400, "missing `path` or `paths`");
      if (req.body?.id && paths.length === 1) {
        // Explicit id (agents): keep the old single-file behaviour.
        const file = paths[0];
        if (!existsSync(file)) throw new HttpError(400, `file not found: ${file}`);
        const info = await probes.get(file);
        const id = String(req.body.id);
        await updateProject((project) => {
          if (project.assets.some((a) => a.id === id)) throw new HttpError(409, `asset id "${id}" already exists`);
          project.assets.push({ id, type: animType(info) ?? info.kind, path: portablePath(lp.dir, info.hyperframes?.entry ?? file) });
          return project;
        }, "asset-added");
        res.status(201).json({ id, ids: [id], media: snapshot().media[id] });
        return;
      }
      const ids = await importFiles(paths);
      const snap = snapshot();
      res.status(201).json({ id: ids[0], ids, media: snap.media[ids[0]] });
    }),
  );

  /**
   * A file that left its place (moved, renamed, another disk): the asset points at the one the
   * person chose. The other missing files found by their names in that same folder are linked
   * too (a folder that moved is one click), and a transcript made for the file goes on counting.
   */
  app.post(
    "/api/assets/:id/relink",
    wrap(async (req, res) => {
      const id = String(req.params.id);
      const file = req.body?.path ? path.resolve(String(req.body.path)) : "";
      if (!file) throw new HttpError(400, "missing `path`");
      const asset = lp.project.assets.find((a) => a.id === id);
      if (!asset) throw new HttpError(404, t("server.noAsset"));
      if (!existsSync(file)) throw new HttpError(400, t("server.fileNotFound", { file }));
      const probed = async (f: string) =>
        probes.get(f).catch((e: Error) => {
          throw new HttpError(400, t("server.badMedia", { name: path.basename(f), reason: e.message.split("\n")[0] }));
        });
      const info = await probed(file);
      const kindOf = (i: MediaInfo) => animType(i) ?? i.kind;
      if (kindOf(info) !== asset.type) throw new HttpError(400, t("server.relinkKind", { name: path.basename(file), is: kindOf(info), was: asset.type }));
      const links = [{ id, file: info.hyperframes?.entry ?? file, info, old: assetPath(lp.dir, asset.path) }];
      const folder = path.dirname(file);
      for (const a of lp.project.assets) {
        if (a.id === id || media.get(a.id) || isAnimationAsset(a)) continue;
        const old = assetPath(lp.dir, a.path);
        const there = path.join(folder, path.basename(old));
        if (!existsSync(there)) continue;
        const i = await probes.get(there).catch(() => null);
        if (i && kindOf(i) === a.type) links.push({ id: a.id, file: there, info: i, old });
      }
      for (const l of links) await transcripts.moved(l.id, l.old, l.info);
      await updateProject((project) => {
        for (const l of links) {
          const a = project.assets.find((x) => x.id === l.id);
          if (a) a.path = portablePath(lp.dir, l.file);
        }
        return project;
      }, "asset-relinked");
      res.json({ id, also: links.slice(1).map((l) => l.id), media: snapshot().media[id] });
    }),
  );

  /** Where imported animations go, and the frame a bare component gets. */
  const animationImport = () => ({ dest: localizedPath(lp.dir, "animations"), ...frameSize(lp.project), fps: lp.project.format.fps });
  /** An animation import, its errors as 400s. */
  const importingAnimation = async <T>(fn: () => Promise<T>): Promise<T> => {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof AnimationImportError) throw new HttpError(400, e.message);
      throw e;
    }
  };

  /** The request body, refused past `max` bytes. */
  async function readBody(req: Request, max: number, tooBig: string): Promise<Buffer> {
    const parts: Buffer[] = [];
    let size = 0;
    for await (const chunk of req as AsyncIterable<Buffer>) {
      size += chunk.length;
      if (size > max) throw new HttpError(413, tooBig);
      parts.push(chunk);
    }
    return Buffer.concat(parts);
  }

  app.post(
    "/api/animations/import",
    wrap(async (req, res) => {
      const src = String(req.body?.path ?? "");
      if (!src) throw new HttpError(400, "missing `path`");
      const abs = path.resolve(lp.dir, src);
      const st = await stat(abs).catch(() => null);
      if (!st) throw new HttpError(400, t("server.fileNotFound", { file: abs }));
      const anim = await importingAnimation(async () => {
        if (st.isDirectory()) return importAnimationFolder(abs, animationImport());
        // A script with everything it uses (images, CSS, imported modules, public/ files).
        return importAnimationFile(abs, animationImport());
      });
      const ids = await importFiles([anim.entry]);
      res.status(201).json({ id: ids[0], ids, folder: portablePath(lp.dir, anim.folder) });
    }),
  );

  app.get(
    "/api/assets/:id/files",
    wrap(async (req, res) => {
      const a = lp.project.assets.find((x) => x.id === req.params.id);
      if (!a || !isAnimationAsset(a)) throw new HttpError(404, t("animImport.assetNotFound", { id: String(req.params.id) }));
      const entry = path.resolve(lp.dir, a.path);
      const folder = path.dirname(entry);
      const files: { path: string; size: number }[] = [];
      const walk = async (dir: string, depth: number): Promise<void> => {
        if (depth > 8 || files.length >= 500) return;
        for (const e of (await readdir(dir, { withFileTypes: true }).catch(() => [])).sort((x, y) => x.name.localeCompare(y.name))) {
          if (e.name.startsWith(".") || e.name === "node_modules") continue;
          const full = path.join(dir, e.name);
          if (e.isDirectory()) await walk(full, depth + 1);
          else if (e.isFile()) files.push({ path: path.relative(folder, full).split(path.sep).join("/"), size: (await stat(full).catch(() => null))?.size ?? 0 });
        }
      };
      await walk(folder, 0);
      // A composition at the project's root shares its folder with everything else: not checked as a whole.
      const own = path.resolve(folder) !== path.resolve(lp.dir);
      const problems = own ? await checkAnimationFolder(folder).catch((e: Error) => [e.message]) : [];
      res.json({ folder: portablePath(lp.dir, folder), entry: path.basename(entry), own, files: own ? files : files.filter((f) => f.path === path.basename(entry)), problems });
    }),
  );

  /**
   * Upload (drag & drop from the OS into the browser): the browser cannot tell
   * us the file's path, so the bytes are copied to <project>/media/. An
   * animation script is checked and gets a folder of its own in
   * <project>/animacoes/ instead.
   */
  app.post(
    "/api/upload",
    wrap(async (req, res) => {
      const raw = String(req.query.name ?? "");
      const name = path.basename(raw).replace(/[<>:"/\\|?*\x00-\x1f]/g, "_");
      if (name && isAnimationScript(name)) {
        const bytes = await readBody(req, MAX_SCRIPT_BYTES, t("animImport.tooBig", { file: name }));
        const anim = await importingAnimation(() => importAnimationScript(name, bytes, animationImport()));
        const ids = await importFiles([anim.entry]);
        res.status(201).json({ id: ids[0], ids, folder: portablePath(lp.dir, anim.folder) });
        return;
      }
      if (!name || !MEDIA_EXT.test(name)) throw new HttpError(400, t("server.badType", { raw: raw }));
      const dir = path.join(lp.dir, "media");
      await mkdir(dir, { recursive: true });
      let file = path.join(dir, name);
      for (let i = 2; existsSync(file); i++) file = path.join(dir, `${path.parse(name).name}_${i}${path.extname(name)}`);
      const tmp = `${file}.upload`;
      try {
        await pipeline(req, createWriteStream(tmp));
        await rename(tmp, file);
      } catch (e) {
        await rm(tmp, { force: true });
        throw e;
      }
      const ids = await importFiles([file]);
      res.status(201).json({ id: ids[0], ids });
    }),
  );

  /** File browser for importing without copying (paths on THIS computer). */
  async function listDir(requested?: string) {
    const dir = path.resolve(lp.dir, requested ?? lp.dir);
    const st = await stat(dir).catch(() => null);
    if (!st?.isDirectory()) throw new HttpError(404, t("server.dirNotFound", { dir: dir }));
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    const dirs: string[] = [];
    const files: { name: string; size: number }[] = [];
    for (const e of entries) {
      if (e.name.startsWith(".") || e.name.startsWith("$")) continue;
      if (e.isDirectory()) dirs.push(e.name);
      else if (e.isFile() && (MEDIA_EXT.test(e.name) || /\.(html?|tsx|jsx)$/i.test(e.name))) {
        const size = (await stat(path.join(dir, e.name)).catch(() => null))?.size ?? 0;
        files.push({ name: e.name, size });
      }
    }
    const collator = new Intl.Collator("pt-BR", { numeric: true, sensitivity: "base" });
    dirs.sort(collator.compare);
    files.sort((a, b) => collator.compare(a.name, b.name));
    const parent = path.dirname(dir);
    return { path: dir, sep: path.sep, parent: parent !== dir ? parent : null, dirs, files, places: places() };
  }
  app.get(
    "/api/fs",
    wrap(async (req, res) => {
      res.json(await listDir(req.query.path ? String(req.query.path) : undefined));
    }),
  );

  function places(): { label: string; path: string }[] {
    const out = [
      { label: t("server.placeProject"), path: lp.dir },
      { label: t("server.placeHome"), path: os.homedir() },
    ];
    for (const sub of ["Videos", "Vídeos", "Downloads", "Desktop", "Área de Trabalho"]) {
      const p = path.join(os.homedir(), sub);
      if (existsSync(p)) out.push({ label: sub, path: p });
    }
    if (process.platform === "win32") {
      for (const letter of "CDEFGHIJKLMNOPQRSTUVWXYZ") {
        const root = `${letter}:\\`;
        if (existsSync(root)) out.push({ label: `${letter}:`, path: root });
      }
    } else {
      // macOS: external drives and memory cards are mounted under /Volumes.
      if (process.platform === "darwin" && existsSync("/Volumes")) out.push({ label: "Volumes", path: "/Volumes" });
      out.push({ label: "/", path: "/" });
    }
    return out;
  }

  app.get(
    "/api/waveform/:assetId",
    wrap(async (req, res) => {
      const info = media.get(String(req.params.assetId));
      if (!info) throw new HttpError(404, t("server.noMedia"));
      const w = await ensureWaveform(lp.dir, info);
      res.set("cache-control", "no-cache").json(w);
    }),
  );

  app.get(
    "/media/:assetId",
    wrap(async (req, res) => {
      const asset = lp.project.assets.find((a) => a.id === req.params.assetId);
      if (!asset) throw new HttpError(404, "unknown asset");
      const original = assetPath(lp.dir, asset.path);
      let file = original;
      const hf = media.get(asset.id)?.hyperframes;
      if (hf || isAnimationAsset(asset)) {
        // An animation only plays from its render.
        const info = media.get(asset.id);
        const out = info && proxyPath(lp.dir, info);
        if (!out || !existsSync(out)) throw new HttpError(404, t("server.hfRendering"));
        res.setHeader("Cache-Control", "no-cache");
        res.sendFile(out, { dotfiles: "allow", acceptRanges: true });
        return;
      }
      if (req.query.variant !== "original") {
        const info = media.get(asset.id);
        if (info && info.kind === "video") {
          const proxy = proxyPath(lp.dir, info);
          if (existsSync(proxy)) file = proxy;
          else if (req.query.variant === "proxy") throw new HttpError(404, "proxy not ready");
        }
      }
      // A file that was moved or deleted: said as such, never a server error.
      if (!existsSync(file)) throw new HttpError(404, t("library.missing"));
      res.setHeader("Cache-Control", "no-cache");
      res.sendFile(file, { dotfiles: "allow", acceptRanges: true });
    }),
  );

  // A sound of an animation: only files the server found inside the animation's folder (by index, never by path).
  app.get(
    "/media/:assetId/sound/:index",
    wrap(async (req, res) => {
      const s = media.get(String(req.params.assetId))?.sounds?.[Number(req.params.index)];
      if (!s || !existsSync(s.file)) throw new HttpError(404, t("server.soundNotFound"));
      res.setHeader("Cache-Control", "no-cache");
      res.sendFile(s.file, { dotfiles: "allow", acceptRanges: true });
    }),
  );

  app.get("/api/jobs", (_req, res) => {
    res.json(jobs.list());
  });

  // The background lane: its state, the person's pause, and the desktop app's power source.
  app.get("/api/background", (_req, res) => {
    res.json(lane.state());
  });
  app.post("/api/background", (req, res) => {
    const b = (req.body ?? {}) as { paused?: unknown; onBattery?: unknown };
    if (typeof b.paused === "boolean") lane.setPaused(b.paused);
    if (typeof b.onBattery === "boolean" && b.onBattery !== onBattery) {
      onBattery = b.onBattery;
      broadcast({ type: "background", state: lane.state() });
    }
    res.json(lane.state());
  });
  // The project's cache: its size by kind, and cleaning it (cache-usage.ts).
  registerCacheRoutes(app, {
    dir: () => lp.dir,
    project: () => lp.project,
    media: () => media,
    active: () => [
      ...jobs.list().filter((j) => j.status === "running" || j.status === "queued").map((j) => j.type as string),
      ...(lane.state().running ? [lane.state().running!.kind] : []),
      // An auto edit in course keeps its checkpoint.
      ...(autoEdit.running ? ["auto-edit"] : []),
    ],
    // What the app still needs comes back: proxies are queued, voice/cutout/speech are made again for the clips that use them.
    cleaned: async (kinds) => {
      await refreshMedia();
      broadcast({ type: "project", reason: "cache", snapshot: snapshot() });
      // The pages read the list of transcripts again (the library's marks).
      if (kinds.includes("transcripts")) for (const a of lp.project.assets) broadcast({ type: "transcript", assetId: a.id });
      if (kinds.includes("transcripts")) for (const a of lp.project.assets) meaning?.transcriptChanged(a.id);
      // What these keep in memory is read again from the (now empty) folders: no log, index or undo that is no longer there.
      if (kinds.includes("visualLog")) await visualLogs.forget();
      if (kinds.includes("footageIndex")) await footage?.forget();
      if (kinds.includes("meaningIndex")) await meaning?.forget();
      if (kinds.includes("screenText")) await screenText?.forget();
      if (kinds.includes("autoEdit")) await autoEdit.reload();
      if (kinds.includes("animationVersions")) animVersions.forget();
      if (kinds.includes("envelope")) envelopes.forget();
      if (kinds.includes("reversed")) reversals.forget();
    },
  });
  app.get("/api/jobs/:id", (req, res) => {
    const job = jobs.get(req.params.id);
    if (!job) res.status(404).json({ error: "unknown job" });
    else res.json(job);
  });
  app.get("/api/jobs/:id/output", (req, res) => {
    const job = jobs.get(req.params.id);
    const out = (job?.result as { output?: string } | undefined)?.output;
    if (!job || job.type !== "render" || job.status !== "done" || !out || !existsSync(out)) res.status(404).json({ error: "no output" });
    else res.sendFile(out, { dotfiles: "allow" });
  });
  app.post("/api/jobs/:id/cancel", (req, res) => {
    res.json({ canceled: jobs.cancel(req.params.id) });
  });

  function startRender(o: { draft: boolean; output?: string; range?: { start: number; end: number }; performance?: PerformanceMode; advanced?: RenderAdvanced; loudness?: boolean }): JobSummary {
    // "Standard volume": on for a final render unless turned off, never for a draft (a quick check of the edit).
    const standard = !o.draft && o.loudness !== false;
    const snap = lp;
    // A file moved, renamed or deleted while the editor was open is still known here (its proxy
    // keeps the preview going): the render is where it is noticed. The library, the timeline and
    // the preview then say so, with "Locate file…", and the render fails by the file's name.
    if (lp.project.assets.some((a) => a.type !== "remotion" && media.has(a.id) && !existsSync(assetPath(lp.dir, a.path)))) {
      void refreshMedia().then(() => broadcast({ type: "project", reason: "media", snapshot: snapshot() }));
    }
    const job: JobSummary = jobs.add("render", o.draft ? "render (draft)" : "render", ({ progress, signal }) =>
      render(snap, {
        voiceFile: (c, info, signal) => voices.ensure(c, info, signal),
        cutoutFile: (c, info, signal) => cutouts.ensure(c, info, signal),
        cutoutImage: (info, signal) => cutouts.ensureImage(info, signal),
        output: o.output,
        draft: o.draft,
        range: o.range,
        performance: o.performance,
        advanced: o.advanced,
        ...(standard ? { loudness: LOUDNESS_TARGET } : {}),
        probeCache: probes,
        signal,
        onProgress: (f, stage) => progress(f, stage),
      }),
    );
    // A final, whole render: the record of the edit is written while it runs (edit-digest.ts).
    if (!o.draft && !o.range) digests?.renderStarted(job.id, snap);
    rendersAsked.set(job.id, { draft: o.draft, ...(o.range ? { range: o.range } : {}) });
    return job;
  }
  /** What each render of this session was asked for (render-share.ts tells the assistant). */
  const rendersAsked = new Map<string, { draft: boolean; range?: { start: number; end: number } }>();

  app.post("/api/render", (req, res) => {
    const b = (req.body ?? {}) as RenderRequest;
    const r = b.range;
    const range =
      r && Number.isFinite(r.start) && Number.isFinite(r.end) && r.end > r.start ? { start: Number(r.start), end: Number(r.end) } : undefined;
    const output = typeof b.output === "string" && b.output.trim() ? b.output.trim() : undefined;
    if (b.performance !== undefined && !isPerformanceMode(b.performance)) return void res.status(400).json({ error: t("settingsSrv.badAccel", { acceleration: String(b.performance) }) });
    const advanced = cleanAdvanced(b.advanced);
    if ("error" in advanced) return void res.status(400).json({ error: advanced.error });
    res.status(202).json(startRender({ draft: !!b.draft, output, range, performance: b.performance, advanced, ...(typeof b.loudness === "boolean" ? { loudness: b.loudness } : {}) }));
  });

  app.get("/api/render/defaults", (_req, res) => {
    res.json(renderDefaults(lp.dir, lp.project));
  });

  // Google Drive (export target and project import).
  const driveSvc = createDriveService({ settings, fetch: opts.googleFetch ?? netFetch, openExternal: opts.openExternal, ...opts.drive });
  driveSvc.auth.on("change", () => broadcast({ type: "drive" }));
  registerDriveRoutes(app, driveSvc, { jobs });
  // A render's state and its link in the person's Drive, for the assistant (render-share.ts).
  chatExtensions.push(new RenderShare({ jobs, drive: driveSvc, asked: (id) => rendersAsked.get(id) }).extension());
  registerExportRoutes(app, { project: () => lp, probes, jobs, drive: driveSvc });
  registerAboutRoutes(app, opts.aboutDir);
  const sequenceRoutes = registerSequenceRoutes(app, { project: () => lp });

  // ---------- recursos and music catalog ----------

  const assetOf = (abs: string) => lp.project.assets.find((a) => path.resolve(lp.dir, a.path) === path.resolve(abs))?.id;
  const recursosChanged = () => broadcast({ type: "recursos" });
  const rwrap = (fn: (req: Request, res: Response) => Promise<unknown>) =>
    wrap(async (req, res) => {
      try {
        await fn(req, res);
      } catch (e) {
        if (e instanceof RecursosError || e instanceof CatalogError) throw new HttpError(e.status, e.message);
        throw e;
      }
    });

  app.get(
    "/api/recursos",
    rwrap(async (_req, res) => {
      res.json(await recursos.list(assetOf));
    }),
  );
  app.get(
    "/api/recursos/file",
    rwrap(async (req, res) => {
      const file = recursos.resolve(String(req.query.path ?? ""));
      if (!existsSync(file)) throw new HttpError(404, t("server.notFound"));
      res.setHeader("Cache-Control", "no-cache");
      res.sendFile(file, { dotfiles: "allow", acceptRanges: true });
    }),
  );
  app.post(
    "/api/recursos/add",
    rwrap(async (req, res) => {
      const paths: string[] = Array.isArray(req.body?.paths) ? req.body.paths.map(String) : [];
      if (!paths.length) throw new HttpError(400, "missing `paths`");
      const added = await recursos.addFiles(String(req.body?.category ?? ""), paths);
      recursosChanged();
      res.status(201).json({ paths: added });
    }),
  );
  app.post(
    "/api/recursos/upload",
    rwrap(async (req, res) => {
      const rel = await recursos.addStream(String(req.query.category ?? ""), String(req.query.name ?? ""), req);
      recursosChanged();
      res.status(201).json({ path: rel });
    }),
  );
  app.post(
    "/api/recursos/from-asset",
    rwrap(async (req, res) => {
      const asset = lp.project.assets.find((a) => a.id === req.body?.assetId);
      if (!asset) throw new HttpError(404, t("server.noAsset"));
      const added = await recursos.addFiles(String(req.body?.category ?? ""), [assetPath(lp.dir, asset.path)]);
      recursosChanged();
      res.status(201).json({ paths: added });
    }),
  );
  app.delete(
    "/api/recursos",
    rwrap(async (req, res) => {
      await recursos.remove(String(req.query.path ?? ""));
      recursosChanged();
      res.json({ ok: true });
    }),
  );
  /** Adds a recurso to the project (by path, no copy), with its credit and license. */
  async function importRecurso(rel: string): Promise<string> {
    const file = recursos.resolve(rel);
    if (!existsSync(file)) throw new HttpError(404, t("server.notFound"));
    const [id] = await importFiles([file]);
    const meta = await recursos.meta(rel);
    if (meta.credit || meta.license || meta.source) {
      await updateProject((project) => {
        const a = project.assets.find((x) => x.id === id);
        if (a) Object.assign(a, { credit: meta.credit, license: meta.license, source: meta.source });
        return project;
      }, "asset-added");
    }
    recursosChanged();
    return id;
  }
  app.post(
    "/api/recursos/import",
    rwrap(async (req, res) => {
      res.status(201).json({ assetId: await importRecurso(String(req.body?.path ?? "")) });
    }),
  );

  app.get(
    "/api/catalog/search",
    rwrap(async (req, res) => {
      const q = req.query;
      const query: CatalogQuery = {
        provider: q.provider === "openverse" || q.kind === "effects" ? "openverse" : "incompetech",
        kind: q.kind === "effects" ? "effects" : undefined,
        q: q.q ? String(q.q) : undefined,
        genre: q.genre ? String(q.genre) : undefined,
        mood: q.mood ? String(q.mood) : undefined,
        length: ["short", "medium", "long"].includes(String(q.length)) ? (String(q.length) as CatalogQuery["length"]) : undefined,
        commercial: q.commercial === "1" || q.commercial === "true",
        sort: ["relevance", "newest", "title", "duration"].includes(String(q.sort)) ? (String(q.sort) as CatalogQuery["sort"]) : undefined,
        page: q.page ? Number(q.page) : 1,
      };
      const result = await catalog.search(query);
      const done = await recursos.downloaded();
      for (const t of result.tracks) t.downloaded = done.get(t.id);
      res.json(result);
    }),
  );
  app.get(
    "/api/catalog/preview",
    rwrap(async (req, res) => {
      const id = String(req.query.id ?? "");
      const ctrl = new AbortController();
      res.on("close", () => ctrl.abort());
      const r = await catalog.open(id, typeof req.headers.range === "string" ? req.headers.range : undefined);
      res.status(r.status);
      for (const h of ["content-length", "content-range", "accept-ranges", "etag", "last-modified"]) {
        const v = r.headers.get(h);
        if (v) res.setHeader(h, v);
      }
      const type = r.headers.get("content-type") ?? "";
      res.setHeader("content-type", type.startsWith("audio/") ? type : "audio/mpeg");
      if (!r.body) return void res.end();
      await pipeline(Readable.fromWeb(r.body as never), res).catch(() => {});
    }),
  );
  app.post(
    "/api/catalog/download",
    rwrap(async (req, res) => {
      const rel = await recursos.download(catalog, String(req.body?.id ?? ""), undefined, req.body?.category === "efeitos" ? "efeitos" : "musicas");
      recursosChanged();
      const assetId = req.body?.import ? await importRecurso(rel) : undefined;
      res.status(201).json({ path: rel, assetId });
    }),
  );

  // Sounds made to order (ElevenLabs: sound effects and music) and the free catalog of effects (sounds.ts).
  const sounds = new Sounds({ settings, fetch: opts.elevenLabsFetch ?? netFetch, projectDir: () => lp.dir, recursos: () => recursos, changed: recursosChanged });
  registerSoundsRoutes(app, sounds);
  chatExtensions.push(
    sounds.extension({
      playhead: () => lp.project.editor?.playhead ?? 0,
      duration: () => snapshot().timeline?.duration ?? 0,
      tracks: () => lp.project.tracks.map((tt) => tt.id),
      searchEffects: async (q) => {
        const result = await catalog.search({ ...q, provider: "openverse", kind: "effects" });
        const done = await recursos.downloaded();
        for (const tr of result.tracks) tr.downloaded = done.get(tr.id);
        return result;
      },
      downloadEffect: async (id) => {
        const rel = await recursos.download(catalog, id, undefined, "efeitos");
        recursosChanged();
        return rel;
      },
      place: async (o) => {
        const asset = await importRecurso(o.path);
        let placed = { asset, clip: "", track: "", start: 0, end: 0 };
        await updateProject((project) => {
          const sources = snapshot().media;
          const r = placeRecurso(project, sources, { category: o.category, assetId: asset, playhead: o.start ?? lp.project.editor?.playhead ?? 0, duration: snapshot().timeline?.duration ?? 0, start: o.start, trackId: o.track });
          const clip = r.project.clips.find((c) => c.id === r.clipId)!;
          if (o.volume !== undefined) clip.audio = { ...clip.audio, volume: o.volume };
          if (o.name) clip.name = o.name;
          placed = { asset, clip: clip.id, track: clip.track, start: clip.start, end: clip.start + clipLength(clip, sources, r.project.assets) };
          return r.project;
        }, "chat");
        return placed;
      },
    }),
  );

  // ---------- user settings ----------

  const elevenFetch = opts.elevenLabsFetch ?? netFetch;
  // The auto reframe's detector, downloaded on demand into the settings folder (Settings, first-run setup).
  const reframeModel = reframeModelFor({ dir: reframeModelDir(settings.file), ...opts.reframeModel });
  registerReframeModelRoutes(app, reframeModel);
  // The face model of "Who speaks" (MediaPipe Face Landmarker), downloaded with the person detector.
  const faceModel = faceModelFor({ dir: faceModelDir(settings.file), ...opts.faceModel });
  registerFaceModelRoutes(app, faceModel);
  // The footage search's model (SigLIP 2), downloaded on demand into the settings folder (Settings, the first search, first-run setup).
  const footageModel = footageModelFor({ dir: footageModelDir(settings.file), ...opts.footageModel });
  registerFootageModelRoutes(app, footageModel);
  // The search by meaning's model (gte-multilingual-base), downloaded on demand the same way.
  const meaningModel = meaningModelFor({ dir: meaningModelDir(settings.file), ...opts.meaningModel });
  registerMeaningModelRoutes(app, meaningModel);
  // The model that reads the text on screen (PP-OCRv6 small), downloaded on demand the same way.
  const screenTextModel = screenTextModelFor({ dir: screenTextModelDir(settings.file), ...opts.screenTextModel });
  registerScreenTextModelRoutes(app, screenTextModel);
  // Updates (app-update.ts): the desktop app's updater, or "not supported" with the models' state.
  const whisperModel = whisperModelFor({ dir: whisperModelDir(settings.file), ...opts.whisper });
  registerAppUpdateRoutes(app, {
    updater: opts.appUpdate,
    current: APP_VERSION,
    settings,
    resources: { whisperModel, reframeModel, faceModel, footageModel, meaningModel, screenTextModel },
  });
  const offAppUpdate = opts.appUpdate?.on((state) => broadcast({ type: "app-update", state }));
  // A render ending lets a held update download go on.
  jobs.on("job", (job: Job) => {
    if ((job.type === "render" || job.type === "export") && job.status !== "running" && job.status !== "queued") opts.appUpdate?.poke();
  });
  registerSettingsRoutes(app, {
    settings,
    reframeModel,
    footageModel,
    meaningModel,
    screenTextModel,
    faceModel,
    recursosDir: () => recursos.dir,
    recursosDirIsDefault: () => !settings.value.recursosDir && !opts.recursosDir,
    desktop: opts.desktop,
    keyCheck: opts.keyCheck,
    elevenFetch,
    // The default model/effort also applies to the open conversation.
    onPatch: async (patch) => {
      if (patch.model || patch.effort) await chat.configure({ model: patch.model, effort: patch.effort });
    },
  });

  // ---------- transcription and automatic cuts ----------

  // The local engine's model, downloaded on demand into the settings folder (Settings › Transcription).
  registerWhisperRoutes(app, whisperModel);
  const transcripts = new Transcripts({
    dir: () => lp.dir,
    project: () => lp.project,
    media: (id) => media.get(id),
    settings,
    jobs,
    fetch: elevenFetch,
    whisper: whisperModel,
    agent: { query: opts.agentQuery, executable: claudeExe, env: envFor },
    envelope: (assetId) => envelopes.knownOf(assetId),
    emit: (ev) => {
      broadcast(ev);
      // A new transcript is better speech for the ducking. A `partial` event (cuts found so far while
      // the analysis runs) stores nothing: it is only forwarded to the clients.
      if (ev.type === "transcript" && !ev.partial) void speechIndex.sync().then(() => broadcast({ type: "project", reason: "speech", snapshot: snapshot() }));
      // Its loudness too, so the cuts made next find it ready.
      if (ev.type === "transcript" && !ev.partial) void envelopes.of(ev.assetId).catch(() => undefined);
      // Its passages are read again for the search by meaning.
      if (ev.type === "transcript" && !ev.partial) meaning?.transcriptChanged(ev.assetId);
    },
  });
  registerTranscriptRoutes(app, transcripts);

  /**
   * The transcripts of the timeline's files with their envelopes, for a cut made on the server
   * (the assistant, the Text workspace's AI jobs): the envelope is awaited, and the transcript read
   * again once it is there (its words are tightened to the voice the first time).
   */
  async function scriptSources(): Promise<ScriptSources> {
    const scripts: ScriptSources = new Map();
    await Promise.all(
      [...new Set(lp.project.clips.map((c) => c.asset))].map(async (id) => {
        let b = await transcripts.read(id).catch(() => null);
        if (!b) return;
        const env = await envelopes.of(id);
        if (env?.voice) b = (await transcripts.read(id).catch(() => null)) ?? b;
        scripts.set(id, { transcript: b.transcript, analysis: b.analysis, ...(env ? { envelope: env } : {}) });
      }),
    );
    // The timeline's order, as before.
    const order = [...new Set(lp.project.clips.map((c) => c.asset))];
    return new Map(order.filter((id) => scripts.has(id)).map((id) => [id, scripts.get(id)!]));
  }

  // ---------- footage index and search ----------

  /** The words said in a file, for the footage search and the search by meaning. */
  const spokenWords = async (assetId: string) => (await transcripts.read(assetId))?.transcript.words.filter((w) => w.type === "word") ?? null;
  meaning = new Meaning({
    dir: () => lp.dir,
    project: () => lp.project,
    lane,
    auto: () => settings.value.footageIndexAuto,
    model: meaningModel,
    embedder: opts.meaningEmbedder,
    words: spokenWords,
    changed: () => broadcast({ type: "project", reason: "meaning", snapshot: snapshot() }),
    tuning: opts.meaningTuning,
  });
  screenText = new ScreenText({
    dir: () => lp.dir,
    project: () => lp.project,
    media: () => media,
    lane,
    auto: () => settings.value.footageIndexAuto,
    model: screenTextModel,
    reader: opts.screenTextReader,
    // Progress goes out with the lane's own events (the background mark).
    changed: (what) => (what === "state" ? broadcast({ type: "project", reason: "screen-text", snapshot: snapshot() }) : undefined),
    tuning: opts.screenTextTuning,
  });
  footage = new Footage({
    dir: () => lp.dir,
    project: () => lp.project,
    media: () => media,
    lane,
    auto: () => settings.value.footageIndexAuto,
    model: footageModel,
    embedder: opts.footageEmbedder,
    words: spokenWords,
    meaning,
    screenText,
    // What is seen, as text: the visual log's scenes are searched too (with or without the model).
    visualLog: (assetId) => visualLogs.logOf(assetId),
    changed: (what) => (what === "state" ? broadcast({ type: "project", reason: "footage", snapshot: snapshot() }) : broadcast({ type: "footage", state: footage!.state() })),
    tuning: opts.footageTuning,
  });
  registerFootageRoutes(app, footage);
  chatExtensions.push(footageChatExtension(footage, () => lp.project));
  chatExtensions.push(screenTextChatExtension(screenText, () => lp.project));
  // The model arrived or left, or the setting changed: look at the queue again.
  const stopFootageModel = footageModel.onChange(() => void footage!.sync().catch(() => {}));
  settings.on(() => void footage!.sync().catch(() => {}));
  const stopMeaningModel = meaningModel.onChange(() => void meaning!.sync().catch(() => {}));
  settings.on(() => void meaning!.sync().catch(() => {}));
  const stopScreenTextModel = screenTextModel.onChange(() => void screenText!.sync().catch(() => {}));
  settings.on(() => void screenText!.sync().catch(() => {}));

  // ---------- the Text workspace's AI jobs (passages, summary, key words, highlights, translation) ----------

  const textAiRoutes = registerTextAiRoutes(app, {
    dir: () => lp.dir,
    project: () => lp.project,
    sources: () => media,
    scripts: () => scriptSources(),
    transcript: (assetId) => transcripts.read(assetId).catch(() => null),
    settings,
    jobs,
    agent: { query: opts.agentQuery, executable: claudeExe, env: envFor, chosen: () => settings.value.agent, agents, agentModel: (agent) => settings.value.agentModels[agent] },
    emit: (ev) => broadcast(ev),
  });

  // ---------- auto edit (auto-edit.ts): the checkpoint, the run the chat card shows, its tools ----------

  // What the app learns about the person's use (learning.ts): next to settings.json.
  const learning = new LearningStore(
    () => learningFile(settings.file),
    () => {
      broadcast({ type: "learning" });
      void digests?.refresh();
    },
  );
  registerLearningRoutes(app, { store: learning, projectFile: () => lp.file, emit: (ev) => broadcast(ev) });

  // Music or someone speaking? Asked before the app transcribes a sound file by itself.
  const isMusic = async (assetId: string): Promise<boolean> => {
    const a = lp.project.assets.find((x) => x.id === assetId);
    if (!a || a.type !== "audio") return false;
    if (likelyMusic(lp.project, assetId)) return true;
    if (opts.musicCheck) return opts.musicCheck(assetId);
    if (process.env.CHRISCUT_MUSIC_CHECK === "off") return false;
    const info = media.get(assetId);
    return info ? (await musicCheckOf(lp.dir, info).catch(() => null))?.music === true : false;
  };
  const autoEdit = new AutoEdit({
    dir: () => lp.dir,
    file: () => lp.file,
    project: () => lp.project,
    sources: () => media,
    music: isMusic,
    transcripts,
    job: (id) => jobs.get(id),
    // The visual log is another feature's: known by its tool, read from the snapshot when it is there.
    visualLogs: () => {
      if (!chatExtensions.some((e) => "make_visual_log" in e.tools)) return null;
      const logs = (snapshot() as { visualLog?: Record<string, { state?: string } | undefined> }).visualLog ?? {};
      return Object.keys(logs).filter((id) => logs[id]?.state === "ready");
    },
    restore: (doc) => setProject(doc, "auto-edit-undo"),
    emit: (ev) => broadcast(ev),
    learning,
    // The narrator option needs an ElevenLabs key (the card marks it when there is none).
    capabilities: () => ({ narration: settings.elevenLabsKeys.length > 0 }),
    built: async (run) => {
      // The journey's run first: the record of the edit reads it for its observations.
      await journey?.built(run).catch(() => {});
      await digests?.buildEnded();
    },
    undone: async (run) => {
      await journey?.undone(run).catch(() => {});
      await digests?.buildUndone();
    },
    stopped: (run) => journey?.stopped(run),
  });
  chatExtensions.push(autoEdit.extension());

  // The assistant's memories as items: its tools, the chat cards and their buttons (memory-tools.ts).
  const memories = new Memories({
    files: () => memoryFiles(path.dirname(settings.file), lp.dir),
    projectFile: () => lp.file,
    learning,
    // The chat is created below; these run during a turn or from a route.
    show: (item) => chat.note(item),
    mark: (id, scope, patch) => chat.markMemory(id, scope, patch),
    changed: () => broadcast({ type: "memory" }),
    forgetOther: (id) => digests!.forgetFromTool(id),
    applied: (items) => (autoEdit.running ? autoEdit.addMemories(items) : undefined),
  });
  chatExtensions.push(memories.extension());
  registerMemoryItemRoutes(app, memories);
  registerAutoEditRoutes(app, autoEdit);

  /**
   * Registers a file as an asset and lets `edit` change the project with it, in ONE project change
   * through the same path as PUT /api/project (one Ctrl+Z); `sources` already knows the new file.
   * Narration and freeze frame use it. Returns the asset's id.
   */
  async function addAssetWith(file: string, edit: (project: Project, assetId: string, sources: Sources) => Project, reason: string): Promise<string> {
    const info = await probes.get(file);
    let id = "";
    await updateProject((project) => {
      [id] = addAssets(project, [file], [info]);
      return edit(project, id, new Map(media).set(id, info));
    }, reason);
    return id;
  }

  // Freeze frame: a still of the frame under the playhead put at a cut (freeze-frame.ts).
  const freezes = new FreezeFrames({ loaded: () => lp, probes, media: () => media, addAsset: addAssetWith });
  chatExtensions.push(freezes.extension());
  // shift_timeline: everything from a point on moves at once (shift.ts).
  chatExtensions.push(shiftExtension({ media: () => media, update: updateProject }));
  app.post(
    "/api/freeze",
    wrap(async (req, res) => {
      const clipId = String(req.body?.clipId ?? "");
      const at = Number(req.body?.t);
      if (!clipId) throw new HttpError(400, "missing `clipId`");
      if (!Number.isFinite(at) || at < 0) throw new HttpError(400, t("server.badTime"));
      try {
        res.json(await freezes.freeze(clipId, at));
      } catch (e) {
        if (e instanceof FreezeError) throw new HttpError(e.status, e.message);
        throw e;
      }
    }),
  );

  // ---------- chat with Claude ----------

  const loudness = new Loudness({
    dir: () => lp.dir,
    project: () => lp.project,
    media: () => media,
    update: updateProject as never,
    measure: opts.loudnessOf,
    progress: (assetId, progress) => broadcast({ type: "loudness", assetId, progress }),
  });
  // Narration and beats for the assistant (narration.ts, beats.ts).
  chatExtensions.push(
    narrationExtension({
      dir: () => lp.dir,
      project: () => lp.project,
      playhead: () => lp.project.editor?.playhead ?? 0,
      tts,
      hasKey: () => settings.elevenLabsKeys.length > 0,
      addAsset: (file, edit) => addAssetWith(file, edit, "chat"),
      storeTranscript: (transcript) => transcripts.store(transcript),
    }),
    beatsExtension({ dir: () => lp.dir, project: () => lp.project, media: () => media }),
    loudness.extension(),
  );
  // Colour: a LUT file (.cube) of a clip. Saved in the project when chosen; read back for the preview.
  app.get(
    "/api/lut",
    wrap(async (req, res) => {
      try {
        res.set("Cache-Control", "no-store").type("text/plain").send(await readLut(lp.dir, String(req.query.path ?? "")));
      } catch (e) {
        if (e instanceof LutError) throw new HttpError(e.status, e.message);
        throw e;
      }
    }),
  );
  app.post(
    "/api/lut",
    wrap(async (req, res) => {
      const b = (req.body ?? {}) as { name?: unknown; text?: unknown };
      try {
        res.json({ path: await saveLut(lp.dir, String(b.name ?? "lut"), b.text as string) });
      } catch (e) {
        if (e instanceof LutError) throw new HttpError(e.status, e.message);
        throw e;
      }
    }),
  );
  // How loud a file is, for the Audio tab's "Level volume" (the page works out the gain and applies it: one undo).
  app.get(
    "/api/loudness/:assetId",
    wrap(async (req, res) => {
      const m = await loudness.ofAsset(String(req.params.assetId));
      if (!m) throw new HttpError(404, t("server.notFound"));
      res.json(m);
    }),
  );
  // The beats of a file or of a catalog track the person is looking at (the music step, docs/AI-JOURNEY.md 5.3).
  const beatsAnswer = (r: { bpm: number; confidence: number; beats: number[] }) => (r.confidence < BEAT_MIN_CONFIDENCE ? { none: true } : { bpm: r.bpm, confidence: r.confidence, beats: r.beats.slice(0, 400) });
  app.get(
    "/api/beats/:assetId",
    wrap(async (req, res) => {
      const info = media.get(String(req.params.assetId));
      if (!info || (info.kind === "image") || !info.hasAudio) throw new HttpError(404, t("server.notFound"));
      res.json(beatsAnswer(await beatsOf(lp.dir, info)));
    }),
  );
  const catalogBeats = new Map<string, ReturnType<typeof beatsAnswer>>();
  app.get(
    "/api/catalog/beats",
    rwrap(async (req, res) => {
      const id = String(req.query.id ?? "");
      if (!id) throw new HttpError(400, t("server.notFound"));
      const kept = catalogBeats.get(id);
      if (kept) return void res.json(kept);
      const r = await catalog.open(id);
      const tmp = path.join(os.tmpdir(), `chriscut-beats-${process.pid}-${Date.now().toString(36)}.audio`);
      try {
        await pipeline(Readable.fromWeb(r.body as never), createWriteStream(tmp));
        const out = beatsAnswer(await analyzeBeats(tmp));
        catalogBeats.set(id, out);
        res.json(out);
      } finally {
        await rm(tmp, { force: true });
      }
    }),
  );
  // What the editor can do on this machine, told in every prompt (capabilities.ts). First: its section leads the others'.
  // A feature with a model of its own gives its state here (e.g. `footageModel: () => !!model.file()`).
  chatExtensions.unshift(
    capabilitiesExtension({
      elevenLabs: () => settings.elevenLabsKeys.length > 0,
      whisperModel: () => !!whisperModel.file(),
      reframeModel: () => !!reframeModel.file(),
      faceModel: () => !!faceModel.files(),
      remotion: remotionOn,
      desktop: () => !!opts.desktop,
      footageModel: () => footageModel.ready,
      meaningModel: () => meaningModel.ready,
      screenTextModel: () => screenTextModel.ready,
      googleDrive: () => driveSvc.auth.connected,
      extensionTools: () => chatExtensions.flatMap((e) => Object.keys(e.tools)),
    }),
  );

  /** The base skill without its front matter: part of every system prompt (the file does not change while the app runs). */
  let baseSkillText: string | null = null;
  const baseSkill = (): string => {
    if (baseSkillText === null) {
      try {
        baseSkillText = readFileSync(path.join(BUILTIN_SKILLS, "chriscut", "SKILL.md"), "utf8").replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "").trim();
      } catch {
        baseSkillText = "";
      }
    }
    return baseSkillText ?? "";
  };
  const readMemories = async () => {
    const f = memoryFiles(path.dirname(settings.file), lp.dir);
    return { global: await readMemoryWithIds(f.global, "global"), project: await readMemoryWithIds(f.project, "project") };
  };
  // After a turn: one more look for preferences worth saving (memory-reflect.ts).
  const reflection = new MemoryReflection({
    enabled: !!opts.memoryReflect?.query || (!opts.agentQuery && process.env.CHRISCUT_MEMORY_REFLECT !== "off"),
    auto: () => settings.value.memoryAuto,
    agents,
    claude: { query: opts.memoryReflect?.query, executable: claudeExe, env: envFor },
    claudeModel: () => (CHAT_MODELS.find((m) => m.id.includes("haiku")) ?? CHAT_MODELS[0]).id,
    agentModel: (agent) => settings.value.agentModels[agent],
    cwd: () => lp.dir,
    memories,
    readMemory: readMemories,
    forgotten: async () => (await learning.read()).forgotten.filter((f) => f.what === "memory").map((f) => f.key),
  });

  // The record of each edit (edit-digest.ts): written while a final render runs, told to the assistant.
  digests = new EditDigests({
    enabled: !!opts.editDigest || (!opts.agentQuery && process.env.CHRISCUT_EDIT_DIGEST !== "off"),
    graceMs: opts.editDigest?.graceMs,
    undoMs: opts.editDigest?.undoMs,
    auto: () => settings.value.memoryAuto,
    agent: () => settings.value.agent,
    agents,
    claude: { query: opts.editDigest?.query, executable: claudeExe, env: envFor },
    claudeModel: () => (CHAT_MODELS.find((m) => m.id.includes("haiku")) ?? CHAT_MODELS[0]).id,
    agentModel: (agent) => settings.value.agentModels[agent],
    dir: () => lp.dir,
    file: () => lp.file,
    project: () => lp.project,
    known: (p) => factsKnownOf(p),
    updateProject,
    learning,
    memories,
    readMemory: readMemories,
    requestsSince: (since) => chat.requestsSince(since),
    emit: (ev) => broadcast(ev),
  });
  chatExtensions.push(digests.extension());
  registerDigestRoutes(app, digests, { learning, file: () => lp.file });

  /** What the server knows about a project that its file does not say (the digest's facts). */
  async function factsKnownOf(p: Project): Promise<FactsKnown> {
    let tl: ReturnType<typeof resolveTimeline> | null = null;
    try {
      tl = resolveTimeline(p, media, { skipMissing: true });
    } catch {
      /* no timeline */
    }
    const clipLength: Record<string, number> = {};
    const speech: Record<string, number> = {};
    for (const c of tl?.clips ?? []) {
      clipLength[c.clip.id] = c.end - c.start;
      const info = media.get(c.asset.id);
      if (!info || !c.audible || (info.kind !== "video" && info.kind !== "audio")) continue;
      const spans = await speechOf(lp.dir, c.asset.id, info).catch(() => null);
      if (!spans) continue;
      const a = c.srcIn;
      const b = c.srcIn + (c.end - c.start) * c.speed;
      let sec = 0;
      for (const [s0, s1] of spans) sec += Math.max(0, Math.min(b, s1) - Math.max(a, s0));
      speech[c.clip.id] = sec / (c.speed || 1);
    }
    const sizes: Record<string, { width: number; height: number }> = {};
    for (const [id, info] of media) if (info.width && info.height) sizes[id] = { width: info.width, height: info.height };
    const narrDirs = localizedPaths(lp.dir, "narration").map((d) => path.resolve(d));
    const narration = p.assets
      .filter((a) => {
        const abs = path.resolve(lp.dir, a.path);
        return narrDirs.some((d) => {
          const r = path.relative(d, abs);
          return !!r && !r.startsWith("..") && !path.isAbsolute(r);
        });
      })
      .map((a) => a.id);
    return { duration: tl?.duration ?? 0, clipLength, sizes, speech, narration };
  }

  /** A path relative to the project, resolved only when it lies inside the attachments folder (any language); else null. */
  function attachmentFile(rel: string): string | null {
    if (!rel || rel.includes("\0") || path.isAbsolute(rel) || /^[a-zA-Z]:/.test(rel)) return null;
    const file = path.resolve(lp.dir, rel);
    for (const dir of localizedPaths(lp.dir, "attachments")) {
      const r = path.relative(path.resolve(dir), file);
      if (r && !r.startsWith("..") && !path.isAbsolute(r)) return file;
    }
    return null;
  }

  /** `context.frameMarks` of a chat message, validated: at most 8, each picture a file of the message or of the attachments folder. */
  function parseFrameMarks(raw: unknown, files: string[]): FrameMarksInput[] {
    if (!Array.isArray(raw)) return [];
    const okFile = (f: string) => (files.includes(f) && !f.includes("..")) || !!attachmentFile(f);
    const out: FrameMarksInput[] = [];
    for (const item of raw.slice(0, 8)) {
      const parsed = FrameMarksItem.safeParse(item);
      if (!parsed.success) continue;
      const d = parsed.data;
      if (!okFile(d.file)) continue;
      out.push({ file: d.file, ...(d.original && okFile(d.original) ? { original: d.original } : {}), ...(d.time !== undefined ? { time: d.time } : {}), size: d.size, marks: d.marks as Mark[] });
    }
    return out;
  }

  /** PNG of the edit at t: a draft still rendered into the cache, read and deleted (the assistant's screenshot and GET /api/frame). */
  async function frameAt(t: number): Promise<Buffer> {
    const out = path.join(lp.dir, CACHE_DIR, `chat-frame-${Date.now()}-${randomUUID().slice(0, 8)}.png`);
    const fps = lp.project.format.fps;
    await render(lp, { still: true, draft: true, output: out, range: { start: t, end: t + 1 / fps }, probeCache: probes });
    try {
      return await readFile(out);
    } finally {
      await rm(out, { force: true });
    }
  }

  /** The timeline for the assistant's descriptions; null when it cannot be resolved (described as unavailable). */
  const timelineNow = () => {
    try {
      return resolveTimeline(lp.project, media, { skipMissing: true });
    } catch {
      return null;
    }
  };

  const chat = new ChatSession(
    {
      dir: () => lp.dir,
      project: () => lp.project,
      describe: () => {
        const s = snapshot();
        return { file: s.file, timeline: s.timeline, media: s.media, missing: s.missing, error: s.error };
      },
      projectFile: () => lp.file,
      moment: (t) => describeMoment(lp.project, timelineNow(), t),
      range: (marks, t) => describeRange(lp.project, timelineNow(), marks, t),
      frameMarks: (inputs) => {
        const tl = timelineNow();
        return frameMarksBlock(inputs, lp.project, tl);
      },
      findPhrase: (q) => findPhrase(lp.project, q),
      playhead: () => lp.project.editor?.playhead ?? 0,
      setProject: (next) => setProject(next, "chat"),
      importFiles,
      captureWindow: opts.captureWindow,
      skills: () => ({
        base: baseSkill,
        list: () => agentSkills.list(),
        read: (name, file) => agentSkills.read(name, file),
        remotion: () => ({ installed: remotionOn(), skills: !!(remotionKit.skillsDir() ?? devSkills()) }),
        ensure: () => remotionKit.ensureSkills(),
      }),
      addHyperframes: async (o) => {
        const abs = path.resolve(lp.dir, o.path);
        if (!isHyperframesPath(abs) && !isRemotionPath(abs)) throw new Error(t("server.notHf", { path: o.path }));
        const [assetId] = await importFiles([abs]);
        let clipId: string | undefined;
        const already = lp.project.clips.find((c) => c.asset === assetId);
        if (already && o.start === undefined && o.track === undefined) clipId = already.id;
        else {
          await updateProject((project) => {
            let p = project;
            let trackId = o.track;
            if (trackId && !p.tracks.some((t) => t.id === trackId)) throw new Error(t("server.noTrack", { trackId: trackId }));
            if (!trackId) {
              const r = addTrack(p, o.role === "tarja" ? t("server.trackLowerThird") : t("server.trackAnimations"));
              p = r.project;
              trackId = r.trackId;
            }
            const r = addClip(p, media, { assetId, trackId, start: o.start ?? p.editor?.playhead ?? 0, duration: o.duration });
            clipId = r.clipId;
            const c = r.project.clips.find((x) => x.id === clipId)!;
            if (o.role) c.role = o.role;
            if (o.name) c.name = o.name;
            return r.project;
          }, "chat");
        }
        // Edited files: render again now (the poll would notice too).
        await checkHyperframes();
        const st = snapshot().media[assetId]?.hyperframes;
        return {
          assetId,
          clipId,
          status:
            st?.status === "ready"
              ? t("server.hfReady")
              : st?.status === "error"
                ? t("server.hfFailed", { error: st.error })
                : t("server.hfLive"),
        };
      },
      hyperframesStatus: async () => {
        const snap = snapshot();
        return lp.project.assets
          .filter((a) => isAnimationAsset(a))
          .map((a) => ({ asset: a.id, path: a.path, clips: lp.project.clips.filter((c) => c.asset === a.id).map((c) => c.id), ...(snap.media[a.id]?.hyperframes ?? { status: "error", error: t("server.notFound") }) }));
      },
      startTranscription: (assetId, o) => transcripts.start(assetId, o),
      script: async () => ({ sources: media, scripts: await scriptSources() }),
      envelope: (assetId) => envelopes.of(assetId),
      transcript: async (assetId) => {
        if (!lp.project.assets.some((a) => a.id === assetId)) throw new TranscriptError(404, t("server.assetMissing", { assetId: assetId }));
        return { bundle: await transcripts.read(assetId), job: transcripts.job(assetId) };
      },
      tts: () => tts,
      memoryFiles: () => memoryFiles(path.dirname(settings.file), lp.dir),
      // Every bullet gets its id here (a file the person wrote by hand is written back once).
      readMemory: readMemories,
      memoryCandidates: async () => candidateLines(await learning.read(), lp.file),
      autoEditUndoneSince: (at) => autoEdit.undoneSince(at),
      // A new turn: the reflection pass of the last one is dropped, and what this one saves is counted from here.
      turnStarted: () => {
        reflection.cancel();
        memories.resetTouched();
      },
      turnEnded: (turn) => {
        reflection.turnEnded(turn, memories.touched);
      },
      animationsBefore: () => animVersions.begin(),
      animationsAfter: async (label) => void (await animVersions.end(label)),
      safeFolders: () => animVersions.noted(),
      extraDirs: () => [recursos.dir, os.tmpdir()],
      extensions: () => chatExtensions,
      autoEdit: (options, o) => autoEdit.request(options, o),
      speakerCheck: async (o) => speakerCheckFor(reframes, lp.project, o.clips),
      frame: (t) => frameAt(t),
      saveFrame: async (png, time) => {
        // The same folder and names as the frames the person marks for the chat; a second one of the same frame is numbered.
        const dir = localizedPath(lp.dir, "attachments");
        await mkdir(dir, { recursive: true });
        const name = frameShotName(time, lp.project.format.fps);
        let file = path.join(dir, name);
        for (let n = 2; existsSync(file); n++) file = path.join(dir, `${path.parse(name).name}_${n}.png`);
        await writeFile(file, png);
        return file;
      },
      startRender,
      listRecursos: () => recursos.list(assetOf),
      searchMusic: (q) => catalog.search(q),
      downloadMusic: async (id) => {
        const rel = await recursos.download(catalog, id);
        recursosChanged();
        return rel;
      },
      useRecurso: async (o) => {
        const assetId = await importRecurso(o.path);
        let clipId = "";
        await updateProject((project) => {
          const r = placeRecurso(project, snapshot().media, { category: o.category, assetId, playhead: o.playhead, duration: snapshot().timeline?.duration ?? 0, where: o.where });
          clipId = r.clipId;
          return r.project;
        }, "chat");
        return { clipId };
      },
      emit: (event) => {
        if (event.op === "busy") onChat(event.busy);
        broadcast({ type: "chat", event });
      },
    },
    {
      query: opts.agentQuery,
      executable: claudeExe,
      env: envFor,
      claudeModels: () => settings.value.claudeModels,
      setClaudeModels: (ids) => {
        if (settings.value.claudeModels?.join(",") !== ids.join(",")) void settings.update({ claudeModels: ids }).catch(() => {});
      },
      agents,
      serverUrl: () => serverUrl,
    },
    () => settings.value,
  );
  // ---------- Edit with AI (journey.ts): the plan, its changes and the build ----------

  journey = new Journey({
    ai: !!opts.journeyPlan?.query || (!opts.agentQuery && process.env.CHRISCUT_JOURNEY_AI !== "off"),
    agent: () => settings.value.agent,
    agents,
    claude: { query: opts.journeyPlan?.query, executable: claudeExe, env: envFor },
    claudeModel: () => settings.value.model || CHAT_MODELS[0].id,
    agentModel: (agent) => settings.value.agentModels[agent],
    dir: () => lp.dir,
    file: () => lp.file,
    project: () => lp.project,
    media: () => media,
    transcript: (assetId) => transcripts.read(assetId).catch(() => null),
    speech: async (assetId) => {
      const info = media.get(assetId);
      return info ? ((await speechOf(lp.dir, assetId, info, { detect: true }).catch(() => null)) as [number, number][] | null) : null;
    },
    music: isMusic,
    visualLog: async (assetId) => {
      const log = await visualLogs.logOf(assetId).catch(() => null);
      const a = lp.project.assets.find((x) => x.id === assetId);
      return log ? visualLogForModel(log, { asset: assetId, name: a ? path.basename(a.path) : assetId, maxChars: 400 }) : null;
    },
    thumb: (assetId) => `/api/footage/thumb/${encodeURIComponent(assetId)}?t=${media.get(assetId)?.kind === "video" ? 1 : 0}`,
    known: (p) => factsKnownOf(p),
    learning,
    memories,
    memoryItems: async () => {
      const f = memoryFiles(path.dirname(settings.file), lp.dir);
      const items = (file: string, scope: "global" | "project") =>
        readMemory(file)
          .then((text) => parseMemory(text, scope).items.map((i) => ({ id: i.id, text: i.text, scope })))
          .catch(() => []);
      return [...(await items(f.project, "project")), ...(await items(f.global, "global"))];
    },
    ready: async () => {
      let voices: { id: string; name: string; usable: boolean }[] = [];
      let eleven: "paid" | "free" | "none" = "none";
      if (settings.elevenLabsKeys.length) {
        eleven = "paid";
        try {
          const list = await tts.voices(getLocale(), false);
          voices = list.voices.map((v) => ({ id: v.id, name: v.name, usable: v.usable }));
          if (list.account?.plan === "free") eleven = "free";
        } catch {
          /* the voices stay unknown */
        }
      }
      const rec = await recursos.list(assetOf).catch(() => null);
      const ownTracks = (rec?.categories ?? []).filter((c) => c.id === "musicas").flatMap((c) => c.items.map((i) => `own:${i.path}`));
      return { assistant: journey!.canAsk(), reframeModel: !!reframeModel.file(), elevenLabs: eleven, voices, ownMusic: ownTracks.length > 0, catalog: true, ownTracks };
    },
    autoEdit,
    setProject: (doc, reason) => setProject(doc, reason),
    chat: {
      busy: async () => (await chat.state()).busy,
      reset: () => chat.reset(),
      send: (text, context, j) => chat.send(text, context as ChatContext | undefined, [], undefined, undefined, [], j),
      note: (o) => chat.noteOutside(o),
      isJourney: (plan) => chat.isJourney(plan),
      lastJourney: () => chat.lastJourney(),
    },
    emit: (ev) => broadcast(ev),
  });
  registerJourneyRoutes(app, journey, { emit: (ev) => broadcast(ev) });

  let serverUrl: string | undefined;
  // The editor's tools for ACP agents (MCP over HTTP, with the chat's token).
  app.all("/mcp/editor", (req, res, next) => {
    chat.handleMcp(req, res).catch(next);
  });
  // The same tools for programs outside the editor, on a listener of their own (external-mcp.ts): off unless the person turns it on.
  const externalMcp = new ExternalMcp({ settings, handle: (req, res) => chat.handleExternalMcp(req, res), tools: () => chat.externalToolNames().length });
  void externalMcp.sync();
  app.get("/api/settings/external-mcp", (_req, res) => {
    res.json(externalMcp.status());
  });
  app.put("/api/settings/external-mcp", (req, res, next) => {
    const b = (req.body ?? {}) as { enabled?: unknown; port?: unknown };
    const patch: { externalMcp?: boolean; externalMcpPort?: number } = {};
    if (typeof b.enabled === "boolean") patch.externalMcp = b.enabled;
    if (b.port !== undefined) {
      if (typeof b.port !== "number" || !Number.isInteger(b.port) || b.port < 1024 || b.port > 65535) return void res.status(400).json({ error: t("externalMcp.badPort") });
      patch.externalMcpPort = b.port;
    }
    settings
      .update(patch)
      .then(() => externalMcp.sync())
      .then(() => res.json(externalMcp.status()))
      .catch(next);
  });
  app.post("/api/settings/external-mcp/token", (_req, res, next) => {
    externalMcp
      .newToken()
      .then((st) => res.json(st))
      .catch(next);
  });
  // After a turn the agent may have edited animation files or the memories.
  let wasBusy = false;
  const onChat = (busy: boolean) => {
    if (wasBusy && !busy) {
      void checkHyperframes().catch(() => {});
      broadcast({ type: "memory" });
    }
    // An auto edit whose turn ended without a report was stopped. Asked on every "not busy" (a turn's
    // last event may come after the next turn began, and then that turn's own end is no edge here),
    // and only when no turn runs now.
    if (!busy) void chat.state().then((s) => (s.busy ? undefined : autoEdit.turnEnded())).catch(() => {});
    wasBusy = busy;
  };

  app.post(
    "/api/chat/permission",
    wrap(async (req, res) => {
      try {
        chat.answer(String(req.body?.id ?? ""), req.body?.allow === true);
      } catch (e) {
        throw new HttpError(409, (e as Error).message);
      }
      res.json({ ok: true });
    }),
  );

  app.post(
    "/api/chat/question",
    wrap(async (req, res) => {
      const raw = req.body?.answers;
      const answers = raw && typeof raw === "object" ? Object.fromEntries(Object.entries(raw as Record<string, unknown>).map(([k, v]) => [k, String(v)])) : null;
      try {
        chat.answerQuestion(String(req.body?.id ?? ""), answers);
      } catch (e) {
        throw new HttpError(409, (e as Error).message);
      }
      res.json({ ok: true });
    }),
  );

  // ---------- assistants and Claude Code sign-in ----------

  const agentRoutes = registerAgentRoutes(app, {
    agents,
    settings,
    env: envFor,
    openExternal: opts.openExternal,
    claudeStatus: opts.agentAuthStatus,
    onClaudeStatus: (status) => broadcast({ type: "agent", status }),
    releaseAgent: (id) => chat.releaseAgent(id),
  });
  agents.onChange(() => broadcast({ type: "agents" }));

  // ---------- the agent's memories ----------

  function memoryView(): Promise<MemoryView> {
    const f = memoryFiles(path.dirname(settings.file), lp.dir);
    return Promise.all([readMemory(f.global), readMemory(f.project)]).then(([g, p]) => ({ global: g, project: p, globalFile: f.global, projectFile: f.project }));
  }
  app.get(
    "/api/memory",
    wrap(async (_req, res) => {
      res.json(await memoryView());
    }),
  );
  app.put(
    "/api/memory",
    wrap(async (req, res) => {
      const f = memoryFiles(path.dirname(settings.file), lp.dir);
      if (typeof req.body?.global === "string") await writeMemory(f.global, req.body.global);
      if (typeof req.body?.project === "string") await writeMemory(f.project, req.body.project);
      res.json(await memoryView());
    }),
  );

  app.get(
    "/api/chat",
    wrap(async (_req, res) => {
      res.json(await chat.state());
    }),
  );
  app.post(
    "/api/chat",
    wrap(async (req, res) => {
      let text = String(req.body?.text ?? "").trim();
      // An Edit with AI build: checked, the checkpoint saved, the prebuilt project applied, then the turn (journey.ts).
      if (req.body?.journey !== undefined && req.body.journey !== null) {
        try {
          const context = req.body?.context && typeof req.body.context === "object" ? (req.body.context as Record<string, unknown>) : undefined;
          res.status(202).json({ ok: true, ...(await journey!.buildFromChat(req.body.journey, text, context)) });
        } catch (e) {
          if (!(e instanceof JourneyError)) throw e;
          res.status(e.status).json({ error: e.message, ...(e.code ? { code: e.code } : {}) });
        }
        return;
      }
      // An auto edit request (the card's options): the options alone are a request, the text is optional.
      let auto: { options: ReturnType<typeof parseAutoEditOptions>; hasText: boolean; shown?: string[] } | undefined;
      if (req.body?.autoEdit !== undefined && req.body.autoEdit !== null) {
        try {
          auto = { options: parseAutoEditOptions(req.body.autoEdit), hasText: !!text };
        } catch (e) {
          throw new HttpError(400, t("autoEdit.badOptions", { message: (e as Error).message }));
        }
        // The custom options as stored (the body's label and meaning are not trusted), and the options the card showed.
        auto.options = await autoEdit.resolve(auto.options);
        const shown = z.array(z.string().min(1).max(40)).max(60).safeParse(req.body.shown);
        if (shown.success) auto.shown = shown.data;
        if (!text) text = t("autoEdit.title");
      }
      // A refinement button of the Auto edit card: its label is noted on the run it refines.
      const refine = typeof req.body?.refine === "string" ? req.body.refine : "";
      // A "Who speaks" check: 1 to SPEAKER_CHECK_MAX reframed clips of this project.
      let check: { clips: string[] } | undefined;
      if (req.body?.speakerCheck !== undefined && req.body.speakerCheck !== null) {
        const parsed = z.object({ clips: z.array(z.string()).min(1).max(SPEAKER_CHECK_MAX) }).safeParse(req.body.speakerCheck);
        if (!parsed.success || !parsed.data.clips.every((id) => lp.project.clips.some((c) => c.id === id && c.reframe))) throw new HttpError(400, t("reframe.badCheck"));
        check = { clips: [...new Set(parsed.data.clips)] };
        if (!text) text = t("reframe.checkAsk");
      }
      if (!text) throw new HttpError(400, "mensagem vazia");
      if ((await chat.state()).busy) throw new HttpError(409, t("server.chatBusy"));
      const files = Array.isArray(req.body?.files) ? (req.body.files as unknown[]).filter((f): f is string => typeof f === "string" && !f.includes("..")).slice(0, 20) : [];
      if (refine) await autoEdit.refined(refine);
      // Pictures the person drew on: validated, and only files of this message or of the attachments folder.
      const context = req.body?.context && typeof req.body.context === "object" ? { ...(req.body.context as ChatContext) } : undefined;
      const frameMarks = parseFrameMarks(context?.frameMarks, files);
      if (context) delete context.frameMarks;
      void chat.send(text, context, files, auto, check, frameMarks).catch((e: Error) => broadcast({ type: "error", message: e.message }));
      res.status(202).json({ ok: true });
    }),
  );
  /** A file the person attaches to a chat message: copied to <project>/<attachments>/ (named in the app's language) for the agent to read. */
  app.post(
    "/api/chat/attach",
    wrap(async (req, res) => {
      const raw = String(req.query.name ?? "");
      const name = path.basename(raw).replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").slice(0, 120);
      if (!name || name.startsWith(".")) throw new HttpError(400, t("server.badName", { raw: raw }));
      const dir = localizedPath(lp.dir, "attachments");
      await mkdir(dir, { recursive: true });
      // replace=: the same picture edited again before it was sent is written over, not copied.
      const over = typeof req.query.replace === "string" ? attachmentFile(req.query.replace) : null;
      let file = over && existsSync(over) ? over : path.join(dir, name);
      if (file !== over) for (let i = 2; existsSync(file); i++) file = path.join(dir, `${path.parse(name).name}_${i}${path.extname(name)}`);
      const tmp = `${file}.upload`;
      try {
        await pipeline(req, createWriteStream(tmp));
        await rename(tmp, file);
      } catch (e) {
        await rm(tmp, { force: true });
        throw e;
      }
      res.status(201).json({ path: path.relative(lp.dir, file).split(path.sep).join("/"), name: path.basename(file), size: (await stat(file)).size });
    }),
  );
  /** A picture of the attachments folder, for the chat's thumbnails: nothing outside that folder, pictures only. */
  app.get(
    "/api/chat/file",
    wrap(async (req, res) => {
      const file = attachmentFile(String(req.query.path ?? ""));
      const type = file ? PICTURE_TYPES[path.extname(file).toLowerCase()] : undefined;
      if (!file || !type || !existsSync(file)) throw new HttpError(404, t("server.notFound"));
      res.setHeader("Content-Type", type);
      res.setHeader("Cache-Control", "no-store");
      res.send(await readFile(file));
    }),
  );
  /** The frame of the edit at t, as a PNG (the frame markup window). */
  app.get(
    "/api/frame",
    wrap(async (req, res) => {
      const raw = String(req.query.t ?? "");
      const at = raw.trim() === "" ? NaN : Number(raw);
      if (!Number.isFinite(at) || at < 0) throw new HttpError(400, t("server.badTime"));
      const duration = snapshot().timeline?.duration ?? 0;
      const fps = lp.project.format.fps;
      const tt = duration > 0 ? Math.min(at, Math.max(0, duration - 1 / fps)) : 0;
      const png = await frameAt(tt);
      res.setHeader("Content-Type", "image/png");
      res.setHeader("Cache-Control", "no-store");
      res.send(png);
    }),
  );
  app.post(
    "/api/chat/prepare",
    wrap(async (_req, res) => {
      res.json(await chat.prepare());
    }),
  );
  app.post("/api/chat/stop", (_req, res) => {
    chat.stop();
    res.json({ ok: true });
  });
  app.post(
    "/api/chat/config",
    wrap(async (req, res) => {
      try {
        const st = await chat.configure({ model: req.body?.model, effort: req.body?.effort, agent: req.body?.agent });
        if (req.body?.agent && req.body.agent !== settings.value.agent) await settings.update({ agent: req.body.agent });
        res.json(st);
      } catch (e) {
        throw new HttpError(400, (e as Error).message);
      }
    }),
  );
  app.delete(
    "/api/chat",
    wrap(async (_req, res) => {
      await chat.reset();
      res.json({ ok: true });
    }),
  );
  // History: saved conversations (this project or all), resume, continue with another assistant, delete.
  app.get(
    "/api/chat/sessions",
    wrap(async (req, res) => {
      res.json(await chat.sessions(req.query.scope === "all" ? "all" : "project"));
    }),
  );
  const chatAction = (fn: (body: Record<string, unknown>) => Promise<unknown>) =>
    wrap(async (req, res) => {
      try {
        res.json(await fn((req.body ?? {}) as Record<string, unknown>));
      } catch (e) {
        throw new HttpError(400, (e as Error).message);
      }
    });
  const optDir = (v: unknown) => (typeof v === "string" && v ? v : undefined);
  app.post("/api/chat/sessions/open", chatAction((b) => chat.open(String(b.id ?? ""), optDir(b.dir))));
  app.post("/api/chat/sessions/continue", chatAction((b) => chat.continueWith(String(b.id ?? ""), String(b.agent ?? ""), optDir(b.dir))));
  app.post("/api/chat/sessions/delete", chatAction((b) => chat.remove(String(b.id ?? ""))));
  app.post("/api/chat/screen", chatAction((b) => chat.useScreen(b.screen === "text" || b.screen === "journey" ? b.screen : "timeline")));

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof ProjectValidationError) {
      res.status(422).json({ error: "invalid project", issues: err.issues });
    } else if (isDocVersionError(err)) {
      // A file from a newer (or much older) ChrisCut: the interface offers the releases page.
      res.status(422).json({ error: err.message, code: err.code, docVersion: err.docVersion, releasesUrl: APP_RELEASES_URL });
    } else if (err instanceof HttpError) {
      res.status(err.status).json({ error: err.message, details: err.details });
    } else {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  await refreshMedia();
  watchFile();
  void digests?.opened().catch(() => {});

  const server = createServer(app);
  server.on("upgrade", (req, socket, head) => {
    if (req.url?.startsWith("/api/events")) {
      wss.handleUpgrade(req, socket, head, (ws) => {
        ws.send(JSON.stringify({ type: "project", reason: "hello", snapshot: snapshot() }));
      });
    } else socket.destroy();
  });

  const port = opts.port ?? 4800;
  const host = opts.host ?? "127.0.0.1";
  await new Promise<void>((resolve) => server.listen(port, host, resolve));
  const addr = server.address();
  const actualPort = typeof addr === "object" && addr ? addr.port : port;
  const url = `http://${host}:${actualPort}`;
  serverUrl = url;
  if (opts.log !== false) console.log(`ChrisCut serving ${lp.file}\n→ ${url}`);

  return {
    url,
    server,
    lane,
    busy: () => jobs.list().some((j) => (j.type === "render" || j.type === "export") && (j.status === "running" || j.status === "queued")),
    close: async () => {
      offAppUpdate?.();
      clearInterval(hfTimer);
      void disposeRemotionBuilds();
      sequenceRoutes.close();
      clearInterval(idleTimer);
      clearTimeout(hfWatchTimer);
      for (const w of hfWatchers.values()) w.close();
      captionWatch?.w.close();
      driveSvc.auth.cancel();
      agentRoutes.close();
      textAiRoutes.close();
      visualLogs.close();
      stopFootageModel();
      footage?.dispose();
      stopMeaningModel();
      meaning?.dispose();
      stopScreenTextModel();
      screenText?.dispose();
      reflection.cancel();
      await externalMcp.close();
      chat.dispose();
      watcher?.close();
      for (const j of jobs.list()) jobs.cancel(j.id);
      for (const c of wss.clients) c.terminate();
      await new Promise<void>((r) => server.close(() => r()));
    },
  };
}
