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
 *   PUT  /api/editor         {editor}     save the editor state alone (playhead, selection, zoom…) into the project file
 *   POST /api/project/open   {file}       open another project (.chris, legacy project.json, or its folder)
 *   POST /api/caption-animation {name, code?, colors?, letters?}   write a custom caption animation's file → {custom} (the editor sets the style)
 *   POST /api/assets         {path|paths, id?}  import media files by path (probe + proxy)
 *   POST /api/upload?name=   raw bytes    copy an uploaded file to <project>/media and import it
 *                                         (an animation script goes to <project>/<animations>/<name>/, checked first)
 *   POST /api/animations/import {path}    an animation script or folder on this computer → <animations>/<name>/
 *   GET  /api/assets/:id/files            the files of an animation's folder, and what is wrong with it
 *   POST /api/chat/attach?name=  raw bytes copy a file attached to a chat message to <project>/<attachments> (app's language)
 *   GET  /api/fs?path=                    list folders/media files (import without copying)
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
 *   GET  /api/catalog/search?provider=incompetech|openverse&q=&genre=&mood=&length=&commercial=&sort=&page=
 *   GET  /api/catalog/preview?id=         stream a track before downloading (range support)
 *   POST /api/catalog/download {id}       save a track into the resources music folder
 *   GET  /api/chat                        chat state (items, model, effort, options)
 *   POST /api/chat           {text, context?}   send a message to Claude (answer arrives over WS)
 *   POST /api/chat/stop | /api/chat/config {model?, effort?, agent?} | /api/chat/prepare | DELETE /api/chat (new conversation)
 *   GET  /api/chat/sessions?scope=project|all   saved conversations (history)
 *   POST /api/chat/sessions/open {id, dir?} | /continue {id, agent, dir?} | /delete {id}
 *   POST /api/chat/screen {screen: "timeline"|"text"}   the panel moved: that screen's last conversation (a new one the first time in "text")
 *   GET  /api/agents · POST /api/agents/:id/install | /login … (agents-routes.ts) · POST /mcp/editor (editor tools for ACP agents)
 *   GET/PUT /api/settings · POST /api/settings/check-key · GET /api/settings/acceleration (GPU found)
 *   POST /api/settings/elevenlabs-keys {key, label?} | DELETE /api/settings/elevenlabs-keys/:id
 *   PUT  /api/settings/elevenlabs-keys/order {ids} | POST /api/settings/elevenlabs-keys/:id/test
 *   GET  /api/transcripts | /api/transcripts/:assetId · POST /api/transcripts/:assetId {force?, language?}
 *   POST /api/transcripts/:assetId/analyze {instructions?}   (see transcribe.ts)
 *   GET  /api/sequence/:assetId · POST /api/sequence/:assetId/op {hash, op} · PUT /api/sequence/:assetId {hash, text}
 *                                         HyperFrames composition as a sequence: read the model, edit the HTML (see sequence.ts)
 *   /api/drive/*                          Google Drive: connect, browse, import; export with options.drive (see google-drive.ts)
 *   WS   /api/events?client=<id>          {type: "project"|"editor"|"media"|"job", ...} (ServerEvent in types.ts)
 */
import { localizedPath } from "./localized-paths.js";
import { customCaptionFile, CustomCaptionError, readCustomCaption, writeCustomCaption } from "../core/caption-custom-file.js";
import { randomUUID } from "node:crypto";
import { bundledAssetsDir, gsapFile } from "../render/captions.js";
import express, { type NextFunction, type Request, type Response } from "express";
import { createServer, type Server } from "node:http";
import { createWriteStream, existsSync, readdirSync, watch, type FSWatcher } from "node:fs";
import { mkdir, readFile, readdir, rename, rm, stat } from "node:fs/promises";
import os from "node:os";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer, WebSocket } from "ws";
import { ProbeCache, type MediaInfo } from "../core/probe.js";
import { contentKeyOf, stableJson, withEditor } from "../core/content-key.js";
import { sameExcept } from "../core/share.js";
import { ensureWaveform } from "../core/waveform.js";
import { assetIdFor, assetPath, fileSig, loadProject, portablePath, projectFromText, readProjectText, sameSig, writeProjectFile, type FileSig, type LoadedProject } from "../core/project-io.js";
import { CACHE_DIR, ensureProxy, hasProxy, proxyPath, proxyRanks, setProxyShortSide } from "../core/proxy.js";
import { resolveTimeline } from "../core/timeline.js";
import { APP_RELEASES_URL, isDocVersionError } from "../schema/doc-version.js";
import { EditorStateSchema, frameSize, isAnimationAsset, parseProject, ProjectValidationError, projectJsonSchema, type Project } from "../schema/project.js";
import { render } from "../render/render.js";
import { placeRecurso } from "../core/place-recurso.js";
import { addClip, addTrack } from "../core/edit.js";
import { CatalogError, MusicCatalog } from "./catalog.js";
import { ChatSession, type AgentQuery } from "./chat.js";
import type { ScriptSource, ScriptSources } from "../core/script.js";
import { agentEnv, bundledClaudeExecutable, hyperframesCli, nodeRuntime, writeShims } from "./claude-code.js";
import { memoryFiles, readMemory, writeMemory } from "./memory.js";
import { describeMoment, findPhrase } from "../core/describe-moment.js";
import { compositionFingerprint, fingerprintChanged, isHyperframesPath, setHyperframesRunner, watchingFingerprints } from "../core/hyperframes.js";
import { limiter } from "../core/limit.js";
import { disposeRemotionBuilds, remotionKit as installedKit, isRemotionPath, markerEntry, readMarker, remotionMarkerFile, serveAnimationFile, serveVendorFile, setRemotionBrowser } from "../core/remotion.js";
import { applyRemotion, registerRemotionRoutes } from "./remotion-routes.js";
import { RemotionKit, type RemotionKitOptions } from "./remotion-kit.js";
import { AgentSkills, hyperframesSkillsDir } from "./agent-skills.js";
import { injectLive, resolveInside, runtimeFile } from "../core/hf-live.js";
import { EDITING_TTL_MS, IDLE_RENDER_MS, idleRenderDecision, type IdleRenderItem } from "../core/render-policy.js";
import { netFetch } from "./net.js";
import type { ElevenFetch } from "./elevenlabs.js";
import { registerTranscriptRoutes, TranscriptError, Transcripts } from "./transcribe.js";
import { registerWhisperRoutes, WhisperModel, type WhisperModelOptions } from "./whisper.js";
import { registerVoiceRoutes, Voices } from "./voice.js";
import { Cutouts, registerCutoutRoutes } from "./cutout.js";
import { SpeechIndex } from "./speech.js";
import { defaultRecursosDir, Recursos, RecursosError } from "./recursos.js";
import { defaultSettingsDir, UserSettings } from "./settings.js";
import { JobQueue, type Job } from "./jobs.js";
import { registerExportRoutes } from "./export-project.js";
import { AnimationImportError, checkAnimationFolder, importAnimationFile, importAnimationFolder, importAnimationScript, isAnimationScript, MAX_SCRIPT_BYTES } from "./animation-import.js";
import { registerAboutRoutes } from "./about.js";
import { AgentManager, type AgentManagerOptions } from "./agents.js";
import { registerAgentRoutes } from "./agents-routes.js";
import { registerSettingsRoutes } from "./settings-routes.js";
import { followLocaleSetting } from "./locale.js";
import { registerSequenceRoutes } from "./sequence.js";
import { createDriveService, registerDriveRoutes, type DriveTuning } from "./google-drive.js";
import type { GoogleFetch } from "./google-oauth.js";
import type { CatalogQuery, EditorSaved, JobSummary, MediaState, MediaSummary, MemoryView, ProjectSnapshot, RenderDefaults, RenderRequest, SaveAck } from "./types.js";
import { cleanAdvanced, type RenderAdvanced } from "../core/render-format.js";
import { setAcceleration, setEncoderProbe, type EncoderProbe } from "../core/gpu.js";
import { isPerformanceMode, type PerformanceMode } from "../core/performance.js";
import { t } from "../i18n/index.js";

/** Built browser UI (vite build → dist/web). */
const WEB_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "dist", "web");
const FONT_EXT = /\.(ttf|otf)$/i;
/** Folders inside an animation whose changes do not change it (renders, caches). */
const HF_IGNORED = new Set(["renders", ".hyperframes", ".chris-cache", "node_modules", ".git", "snapshots"]);
/**
 * Whether a folder watcher that says nothing means nothing changed. Windows and macOS watch a whole folder
 * tree natively. Elsewhere (Linux) Node follows each file by itself and loses a file once it is replaced
 * (written to a temporary file and renamed over it, as this editor and most code editors save): later
 * changes to it go unreported. There the animation folders are read at every check, as they always were.
 */
const WATCHER_SEES_EVERY_CHANGE = process.platform === "win32" || process.platform === "darwin";
const MEDIA_EXT = /\.(mp4|mov|m4v|mkv|webm|avi|mts|m2ts|mxf|png|jpe?g|webp|bmp|gif|tiff?|wav|mp3|m4a|aac|flac|ogg)$/i;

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
  /** Replaces the graphics card's test encode (tests: a fake GPU; see core/gpu.ts). */
  encoderProbe?: EncoderProbe;
  /**
   * Animation folders (tests): `remember` trusts a silent folder watcher (default: on Windows and macOS, see
   * WATCHER_SEES_EVERY_CHANGE), `maxAgeMs` for how long (default FINGERPRINT_MAX_AGE_MS), `pollMs` is the
   * period of the check that does not depend on the watcher (default 2500), `watch` replaces fs.watch.
   */
  animationWatch?: { remember?: boolean; maxAgeMs?: number; pollMs?: number; watch?: typeof watch };
}

export interface RunningServer {
  url: string;
  server: Server;
  close: () => Promise<void>;
}

class HttpError extends Error {
  constructor(public status: number, message: string, public details?: unknown) {
    super(message);
  }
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
  // Finding Claude Code runs the CLI once (`claude --version`, seconds on a slow start): the editor does not
  // wait for it to show. Only what starts an assistant waits (the gate below, right after `app` is made).
  let claudeLocated = false;
  const locatingClaude = agents
    .locate("claude")
    .catch(() => null)
    .then(() => void (claudeLocated = true));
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
    for (const info of media.values()) queueProxy(info);
  });

  const app = express();
  // What depends on where Claude Code is waits until it was looked for (see `locatingClaude`), so it answers
  // as it did when the server only listened after that: the assistants' status and sign-in (every request),
  // and what starts an assistant, i.e. a message or a transcription with its analysis (not the GETs, which the
  // editor asks for as it opens and which do not use the executable).
  app.use(["/api/agent", "/api/agents", "/api/chat", "/api/transcripts", "/mcp"], (req, _res, next) => {
    if (claudeLocated || (req.method === "GET" && !req.baseUrl.startsWith("/api/agent"))) next();
    else void locatingClaude.then(() => next());
  });
  app.use(express.json({ limit: "20mb" }));

  const wss = new WebSocketServer({ noServer: true });
  /** The page each socket belongs to (the id it gave when it connected): a page's own save is not sent back to it. */
  const socketClient = new WeakMap<WebSocket, string>();
  /**
   * Reasons of "project" events that are not about the project's content (a preview
   * copy finished, voice/cutout/speech progress, an animation's render…): they go
   * out as "media" events, without the project, so no page receives, parses and
   * compares the whole project for them.
   */
  const MEDIA_REASONS = new Set(["proxy", "voice", "cutout", "speech", "media", "caption-animation"]);
  /** Sends an event to every open page (`except`: all but that page). Nothing is serialized when nobody listens. */
  const broadcast = (msg: unknown, except?: string) => {
    const to = [...wss.clients].filter((c) => c.readyState === WebSocket.OPEN && !(except && socketClient.get(c) === except));
    if (!to.length) return;
    const ev = msg as { type?: string; reason?: string; snapshot?: ProjectSnapshot };
    if (ev.type === "project" && ev.snapshot && MEDIA_REASONS.has(ev.reason ?? "")) {
      const { project: _project, key: _key, ...state } = ev.snapshot;
      msg = { type: "media", reason: ev.reason, state: state satisfies MediaState };
    }
    const data = JSON.stringify(msg);
    for (const c of to) c.send(data);
  };
  jobs.on("job", (job: Job) => broadcast({ type: "job", job }));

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
  // "Remove background": masks of the video clips that ask for it (cutout.ts).
  const cutouts = new Cutouts({
    dir: () => lp.dir,
    project: () => lp.project,
    media: () => media,
    jobs,
    changed: () => broadcast({ type: "project", reason: "cutout", snapshot: snapshot() }),
  });
  registerCutoutRoutes(app, cutouts, () => lp.dir);
  // Automatic ducking: speech of the files that speak (speech.ts).
  const speechIndex = new SpeechIndex({
    dir: () => lp.dir,
    project: () => lp.project,
    media: () => media,
    jobs,
    changed: () => broadcast({ type: "project", reason: "speech", snapshot: snapshot() }),
  });

  /** ffprobe runs at a time when a project opens: enough to be quick, few enough to leave the machine alone. */
  const probeSlot = limiter(4);
  /** Animations one at a time, as before: a Remotion probe compiles and opens a headless browser. */
  const animationSlot = limiter(1);
  const rememberFolders = opts.animationWatch?.remember ?? WATCHER_SEES_EVERY_CHANGE;
  /** For the checks that run again by themselves: a watched animation folder that reported no change is not read. */
  const rememberedProbe = { remembered: true, maxAgeMs: opts.animationWatch?.maxAgeMs };
  const watchFolder = opts.animationWatch?.watch ?? watch;
  /** The project folder whose probe results are kept on disk (see ProbeCache.persist), and its file being read. */
  let probesFor: { dir: string; ready: Promise<void> } | undefined;
  /** Whether some clip asked for "Improve voice" / "Remove background" at the last refresh. */
  let voiceWanted = false;
  let cutoutWanted = false;

  async function refreshMedia(): Promise<void> {
    const { project, dir } = lp;
    // A refresh that overlaps the first one waits for the same read, so it does not probe what the file knows.
    if (probesFor?.dir !== dir) probesFor = { dir, ready: probes.persist(dir).catch(() => {}) };
    await probesFor.ready;
    // A watched animation folder that reported no change is not read again (a save happens many times a
    // minute); the watcher and the periodic check below pick up a change that arrives a moment late.
    const found = await Promise.all(
      project.assets.map((a) =>
        (isAnimationAsset(a) ? animationSlot : probeSlot)(() =>
          probes.get(assetPath(dir, a.path), rememberedProbe).then(
            (info) => ({ info }),
            (error: Error) => ({ error }),
          ),
        ),
      ),
    );
    const next = new Map<string, MediaInfo>();
    const errors = new Map<string, string>();
    const code = new Map<string, string>();
    let animations = false;
    for (const [i, a] of project.assets.entries()) {
      const r = found[i];
      if ("info" in r) {
        next.set(a.id, r.info);
        if (r.info.hyperframes) animations = true;
        continue;
      }
      /* missing file: reported in the snapshot */
      if (a.type !== "remotion") continue;
      const last = media.get(a.id);
      if (last && installedKit()) {
        next.set(a.id, last);
        code.set(a.id, r.error.message);
        if (last.hyperframes) animations = true;
      } else errors.set(a.id, r.error.message);
    }
    media = next;
    mediaErrors = errors;
    codeErrors = code;
    for (const info of media.values()) if (!info.hyperframes) queueProxy(info);
    // Animations are rendered by the idle worker (idleTick); their folders are watched for changes.
    if (animations || hfWatchers.size) watchAnimations();
    // These two resolve the whole timeline to find their clips: skipped while no clip asks for them
    // (and none did at the last refresh, whose state would otherwise stay behind). The flags are set
    // before waiting, so a refresh that overlaps this one still sees that a sync is under way.
    const wantsVoice = project.clips.some((c) => !!c.audio?.voice);
    const wantsCutout = project.clips.some((c) => !!c.cutout);
    const syncVoice = wantsVoice || voiceWanted;
    const syncCutout = wantsCutout || cutoutWanted;
    voiceWanted = wantsVoice;
    cutoutWanted = wantsCutout;
    if (syncVoice) await voices.sync().catch(() => {});
    if (syncCutout) await cutouts.sync().catch(() => {});
    await speechIndex.sync().catch(() => {});
  }

  /** Asset path → how soon the preview needs its copy (lowest first), for the project and playhead as they are now. */
  let proxyOrder: { project: Project; media: Map<string, MediaInfo>; playhead: number; byPath: Map<string, number> } | null = null;
  function proxyRank(file: string): number {
    const playhead = lp.project.editor?.playhead ?? 0;
    if (proxyOrder?.project !== lp.project || proxyOrder.media !== media || proxyOrder.playhead !== playhead) {
      const byAsset = proxyRanks(lp.project, (id) => media.get(id)?.duration);
      const byPath = new Map<string, number>();
      for (const [id, rank] of byAsset) {
        const f = media.get(id)?.path;
        if (f !== undefined && rank < (byPath.get(f) ?? Infinity)) byPath.set(f, rank);
      }
      proxyOrder = { project: lp.project, media, playhead, byPath };
    }
    return proxyOrder.byPath.get(file) ?? Infinity;
  }

  function queueProxy(info: MediaInfo): void {
    // Animations are rendered by the idle worker (idleTick), never right away.
    if (info.hyperframes) return void watchAnimations();
    const key = info.path;
    if (info.kind !== "video" || hasProxy(lp.dir, info) || proxyJobs.has(key)) return;
    const dir = lp.dir;
    const label = path.basename(info.path);
    // Preview copies are background work: one at a time in their own lane (jobs.ts), on half the cores and at a
    // lower OS priority ("balanced"), so the person's editing and the jobs they ask for come first; and in the
    // order the preview needs them (the file under the playhead, then by first use on the timeline).
    const job = jobs.add(
      "proxy",
      label,
      ({ progress, signal }) =>
        ensureProxy(dir, info, (f) => progress(f), signal, { performance: "balanced" }).finally(() => {
          proxyJobs.delete(key);
          broadcast({ type: "project", reason: "proxy", snapshot: snapshot() });
        }),
      { rank: () => proxyRank(key) },
    );
    proxyJobs.set(key, job);
  }

  /**
   * HyperFrames animations change when the agent edits their files: look for that.
   * `remembered`: for the checks that repeat by themselves (the timer, the watcher, which first says which
   * folder changed): a watched folder that reported no change is not read again. A caller that knows files
   * were just edited (the end of an assistant's turn) reads the folders now.
   */
  async function checkHyperframes(remembered = false): Promise<void> {
    const assets = lp.project.assets.filter((a) => isAnimationAsset(a));
    if (!assets.length) return;
    let changed = false;
    for (const a of assets) {
      let failed = false;
      const info = await probes.get(assetPath(lp.dir, a.path), remembered ? rememberedProbe : {}).catch((e: Error) => {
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
  // The safety net of the folder watchers (watchAnimations): where a folder could not be watched, or the
  // watcher cannot be trusted (WATCHER_SEES_EVERY_CHANGE), it is read every time, as before; otherwise only
  // when its remembered fingerprint got old (FINGERPRINT_MAX_AGE_MS), in case the watcher missed a change.
  let hfChecking = false;
  const hfTimer = setInterval(() => {
    if (hfChecking) return;
    hfChecking = true;
    void checkHyperframes(true)
      .catch(() => {})
      .finally(() => (hfChecking = false));
  }, opts.animationWatch?.pollMs ?? 2500);

  // ---------------------------------------------------------------- animations: render when idle

  const idleMs = opts.idleRenderMs ?? IDLE_RENDER_MS;
  /** Last user activity (UI playback, edits, clicks: POST /api/activity, PUT /api/project). */
  let lastActivity = Date.now();
  const touch = () => (lastActivity = Date.now());
  /** Animation whose sequence is open for editing (not rendered meanwhile): POST /api/activity {editing}. */
  let editingAnimation: { assetId: string; at: number } | null = null;
  /** When each missing render was first seen (the longest wait counts from there). */
  const missingSince = new Map<string, number>();
  /** The one animation render running in the background. */
  let idleJob: { key: string; job: Job; canceled?: boolean } | null = null;
  const hfRenderKey = (info: MediaInfo) => `${info.path}|${info.hyperframes!.key}`;
  const hfFailed = (info: MediaInfo) => !!hfErrors.get(info.path)?.startsWith(info.hyperframes!.key + "|");

  /** Animations of the project, in timeline order (what plays first renders first). */
  let hfMemo: { project: Project; media: Map<string, MediaInfo>; infos: MediaInfo[] } | null = null;
  function hfMedia(): MediaInfo[] {
    // The project, the media and the code errors are replaced, never changed in place: same objects, same answer.
    if (hfMemo?.project === lp.project && hfMemo.media === media) return hfMemo.infos;
    const out: MediaInfo[] = [];
    const animated = lp.project.assets.filter((a) => media.get(a.id)?.hyperframes);
    if (animated.length) {
      const firstUse = new Map<string, number>();
      for (const c of lp.project.clips) if (c.start < (firstUse.get(c.asset) ?? Infinity)) firstUse.set(c.asset, c.start);
      const use = (id: string) => firstUse.get(id) ?? Infinity;
      const seen = new Set<string>();
      // A stable sort: animations no clip uses keep the order of the assets, after the others.
      for (const a of animated.sort((x, y) => (use(x.id) === use(y.id) ? 0 : use(x.id) - use(y.id)))) {
        const m = media.get(a.id)!;
        // A version whose code no longer compiles is not rendered (its files are not that version any more).
        if (seen.has(hfRenderKey(m)) || codeErrors.has(a.id)) continue;
        seen.add(hfRenderKey(m));
        out.push(m);
      }
    }
    hfMemo = { project: lp.project, media, infos: out };
    return out;
  }

  /** Every animation was rendered at the last look: nothing to decide until something changes or this time passes. */
  let idleSettled: { infos: MediaInfo[]; until: number } | null = null;

  function idleTick(): void {
    if (opts.renderHyperframes === false) return;
    const infos = hfMedia();
    const now = Date.now();
    // Four times a second for as long as the editor is open: when there is nothing to render (no animation, or
    // all of them rendered a moment ago) it stops here, without touching the disk or the job list.
    if (!idleJob && !missingSince.size && (!infos.length || (idleSettled?.infos === infos && now < idleSettled.until))) return;
    const editingPath = editingAnimation && now - editingAnimation.at < EDITING_TTL_MS ? media.get(editingAnimation.assetId)?.path : undefined;
    const items: IdleRenderItem[] = infos.map((m) => {
      const key = hfRenderKey(m);
      const ready = hasProxy(lp.dir, m);
      if (!ready && !missingSince.has(key)) missingSince.set(key, now);
      return { key, ready, failed: hfFailed(m), editing: m.path === editingPath, since: missingSince.get(key) };
    });
    for (const k of missingSince.keys()) if (!items.some((i) => i.key === k && !i.ready)) missingSince.delete(k);
    // A render deleted from the cache folder meanwhile is noticed at the next look, 2 s later.
    idleSettled = !idleJob && items.every((i) => i.ready) ? { infos, until: now + 2000 } : null;
    const busy = jobs.active("render", "export");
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
        .then(() => void hfErrors.delete(info.path))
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
      // A lane of its own (one render at a time anyway): it does not wait behind the queue of preview copies.
      { quiet: true, lane: "animation" },
    );
    idleJob = { key, job };
    broadcast({ type: "project", reason: "proxy", snapshot: snapshot() });
  }
  const idleTimer = setInterval(idleTick, 250);

  /** One watcher per animation folder used in the project: any change invalidates its render at once. */
  const hfWatchers = new Map<string, { w: FSWatcher; stop: () => void }>();
  let hfWatchTimer: NodeJS.Timeout | undefined;
  function watchAnimations(): void {
    const roots = new Set<string>();
    for (const a of lp.project.assets) {
      const m = media.get(a.id);
      if (m?.hyperframes) roots.add(path.dirname(m.hyperframes.entry));
    }
    const unwatch = (root: string) => {
      const h = hfWatchers.get(root);
      if (!h) return;
      h.w.close();
      // No watcher, no remembered fingerprint: the folder is read at every check again.
      h.stop();
      hfWatchers.delete(root);
    };
    for (const root of hfWatchers.keys()) if (!roots.has(root)) unwatch(root);
    for (const root of roots) {
      if (hfWatchers.has(root)) continue;
      try {
        const w = watchFolder(root, { recursive: true }, (_ev, name) => {
          const first = String(name ?? "").split(/[\\/]/)[0];
          if (HF_IGNORED.has(first)) return;
          // The folder's remembered fingerprint is dropped at once; the check itself waits for the burst to end.
          fingerprintChanged(root);
          clearTimeout(hfWatchTimer);
          hfWatchTimer = setTimeout(() => void checkHyperframes(true).catch(() => {}), 60);
        });
        w.on("error", () => (hfWatchers.get(root)?.w === w ? unwatch(root) : w.close()));
        // From here on the folder's fingerprint is remembered between changes (hyperframes.ts), where the
        // watcher can be trusted to report every one of them.
        hfWatchers.set(root, { w, stop: rememberFolders ? watchingFingerprints(root) : () => {} });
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

  /** What the server knows besides the project: the files, the missing ones, voices, cutouts, speech, fonts. */
  function mediaState(): MediaState & { fonts: string[] } {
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
    return {
      file: lp.file,
      media: mediaOut,
      missing,
      ...(Object.keys(errs).length ? { mediaErrors: errs } : {}),
      timeline,
      error,
      ...(Object.keys(voice).length ? { voice } : {}),
      ...(Object.keys(cutout).length ? { cutout } : {}),
      ...speechIndex.snapshot(),
      ...captionAnimationSnapshot(),
      fonts: fontUrls(),
    };
  }

  /** The project with its content key (worked out once per version of the project) and the state of its files. */
  function snapshot(): ProjectSnapshot & { fonts: string[] } {
    return { project: lp.project, key: contentKeyOf(lp.project), ...mediaState() };
  }

  /**
   * The custom caption animation's code for the preview (checked, never run
   * here; it runs in the preview's captions page), and a watcher on its folder
   * so an edit of the file shows at once.
   */
  let captionWatch: { dir: string; w: FSWatcher } | null = null;
  /**
   * The code last read, for as long as nothing can have changed it: the same version of
   * the project (every edit, the assistant's included, makes a new one, and a new
   * animation comes with an edit), no event from the folder's watcher since, and no
   * write through this server. Snapshots in between (job progress, media, the editor's
   * state) then do not touch the disk. Only a good read is kept: a missing or refused
   * file is looked at again every time.
   */
  let captionRead: { project: Project; out: { code?: string; error?: string } } | null = null;
  function captionAnimationSnapshot(): Pick<ProjectSnapshot, "captionAnimation"> {
    const st = lp.project.subtitles.style;
    const file = st.custom ? customCaptionFile(lp.dir, st.custom.path) : null;
    const dir = file ? path.dirname(file) : "";
    if (captionWatch && captionWatch.dir !== dir) {
      captionWatch.w.close();
      captionWatch = null;
      captionRead = null;
    }
    if (dir && !captionWatch && existsSync(dir)) {
      try {
        let timer: NodeJS.Timeout | undefined;
        const w = watch(dir, () => {
          captionRead = null;
          clearTimeout(timer);
          timer = setTimeout(() => broadcast({ type: "project", reason: "caption-animation", snapshot: snapshot() }), 80);
        });
        w.on("error", () => {
          w.close();
          captionRead = null;
          if (captionWatch?.w === w) captionWatch = null;
        });
        captionWatch = { dir, w };
      } catch {
        /* no watch here: the next snapshot still reads the file */
      }
    }
    if (st.animation !== "custom") return {};
    let r = captionWatch && captionRead?.project === lp.project ? captionRead.out : null;
    if (!r) {
      r = readCustomCaption(lp.dir, st.custom);
      captionRead = captionWatch && r.code !== undefined ? { project: lp.project, out: r } : null;
    }
    return { captionAnimation: { ...(st.custom ? { path: st.custom.path } : {}), ...r } };
  }

  /**
   * A file's transcript for the assistant's script tools, read once per version of the
   * files it comes from: what `transcripts.read` answers depends only on the bundle
   * file and on the media file's size and time (the bundle is refused when the media
   * changed), so the same signature gives the same answer, "no transcript" included,
   * without reading and parsing the bundle (about 1 MB per hour of speech) at every
   * tool call.
   */
  const scriptBundles = new Map<string, { sig: string; out: ScriptSource | null }>();
  async function scriptBundle(assetId: string): Promise<ScriptSource | null> {
    const asset = lp.project.assets.find((a) => a.id === assetId);
    if (!asset) return null;
    const sign = async (file: string) => {
      const st = await stat(file).catch(() => null);
      return st ? `${file}|${st.size}|${st.mtimeMs}` : `${file}|`;
    };
    const sig = `${await sign(transcripts.file(assetId))}\n${await sign(assetPath(lp.dir, asset.path))}`;
    const hit = scriptBundles.get(assetId);
    if (hit?.sig === sig) return hit.out;
    const b = await transcripts.read(assetId).catch(() => null);
    const out: ScriptSource | null = b ? { transcript: b.transcript, analysis: b.analysis } : null;
    scriptBundles.set(assetId, { sig, out });
    return out;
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

  /**
   * The project file as we last read or wrote it. While the file still has this
   * signature (size, time, inode) nobody else wrote it, and syncFromDisk is one
   * stat instead of read + parse + validate + compare. A write of the same size
   * within the file system's time step would leave the signature as it is, so
   * until the signature has been seen unchanged RACY_MS after it was taken
   * (`settled`) the bytes are compared too: a read and a string comparison,
   * still no parse. Our own writes go through here, so the folder watcher's
   * reaction to them stops at that comparison.
   */
  let disk: { file: string; text: string; sig: FileSig; at: number; settled: boolean } | null = null;
  /** Longer than the coarsest file time step we may meet (2 s on FAT, 1 s on HFS+ and ext3). */
  const RACY_MS = 2500;

  /** Writes a validated project to the file (one serialization) and makes it the current one. */
  async function storeProject(project: Project): Promise<void> {
    const file = lp.file;
    const { text, sig } = await writeProjectFile(file, project);
    disk = sig ? { file, text, sig, at: Date.now(), settled: false } : null;
    lp = { ...lp, project };
  }

  /** Validates, writes and announces a project (the chat's and the server's own edits). */
  async function writeProject(next: unknown, reason: string): Promise<void> {
    await commitProject(parseProject(next), reason);
  }

  /**
   * Writes and announces an already validated project. `except`: the page
   * whose save this is; it gets the answer of its request instead of the
   * event. Returns the snapshot it made, the only one of the save.
   */
  async function commitProject(project: Project, reason: string, except?: string): Promise<ProjectSnapshot & { fonts: string[] }> {
    const before = lp.project;
    await storeProject(project);
    if (fileError) {
      fileError = false;
      broadcast({ type: "file-error", message: null });
    }
    await refreshFor(before);
    const snap = snapshot();
    broadcast({ type: "project", reason, snapshot: snap }, except);
    return snap;
  }

  /**
   * After the project changed from `before`. The files are read again only when
   * the assets changed, or one of them is unknown or no longer the file that
   * was read; an edit that left the files alone only updates what depends on
   * the clips; a change of the editor state alone needs nothing. (Animations
   * are followed by their folder watchers and checkHyperframes, not by saves.)
   */
  async function refreshFor(before: Project): Promise<void> {
    const now = lp.project;
    if (sameExcept(before, now, "editor") || contentKeyOf(before) === contentKeyOf(now)) return retryProxies();
    if (JSON.stringify(before.assets) !== JSON.stringify(now.assets) || (await filesChanged())) return refreshMedia();
    retryProxies();
    await voices.sync().catch(() => {});
    await cutouts.sync().catch(() => {});
    await speechIndex.sync().catch(() => {});
  }

  /**
   * Every save asks again for the preview copies that are missing (one that
   * failed or was cancelled): a check per video already probed, no probe.
   * Animations are left to their own watchers; a folder whose watcher failed
   * is watched again here (a map lookup per animation when all are watched).
   */
  function retryProxies(): void {
    for (const info of media.values()) if (!info.hyperframes) queueProxy(info);
    watchAnimations();
  }

  /** A file of the project is not known yet, or is no longer the one that was read (its size or date changed). */
  async function filesChanged(): Promise<boolean> {
    const dir = lp.dir;
    const changed = await Promise.all(
      lp.project.assets.map(async (a) => {
        const m = media.get(a.id);
        if (!m) return true;
        if (m.hyperframes) return false;
        const st = await stat(assetPath(dir, a.path)).catch(() => null);
        return !st || st.size !== m.size || st.mtimeMs !== m.mtimeMs;
      }),
    );
    return changed.includes(true);
  }

  /**
   * Loads the project file if it changed on disk (an agent wrote it). Called by the
   * file watcher, and before every save so a save never overwrites a change the
   * watcher has not picked up yet. A file that is still the one we read or
   * wrote costs a stat (see `disk`).
   */
  async function syncFromDisk(): Promise<void> {
    const file = lp.file;
    const at = Date.now();
    const sig = await fileSig(file);
    const mine = disk?.file === file ? disk : null;
    const unchanged = !!sig && !!mine && sameSig(sig, mine.sig);
    if (unchanged && mine!.settled) return;
    let text: string;
    let next: LoadedProject;
    try {
      text = await readProjectText(file);
      if (mine && text === mine.text) {
        // The bytes we know. Seen unchanged long enough after the signature was taken, a later write cannot keep it.
        if (!unchanged) disk = sig ? { ...mine, sig, at, settled: false } : null;
        else if (at - mine.at > RACY_MS) mine.settled = true;
        return;
      }
      next = projectFromText(file, text);
    } catch (e) {
      // Unknown again: the next look reads it whole, also when it is put back as it was.
      disk = null;
      if (!existsSync(file) || file !== lp.file) return;
      if (!fileError) {
        fileError = true;
        const code = (e as { code?: unknown }).code;
        broadcast({ type: "file-error", message: (e as Error).message, ...(typeof code === "string" ? { code } : {}) });
      }
      return;
    }
    if (file !== lp.file) return;
    disk = sig ? { file, text, sig, at, settled: false } : null;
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
        res.type("html").send(injectLive(await readFile(file, "utf8"), { runtimeUrl: "/hf/_lib/runtime.js", variables }));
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
    /** The editor's page names itself: it gets a short answer, and no event for its own save. */
    const client = req.get("x-chris-client") || undefined;
    // Validated once: the same parsed project is compared, merged and written below.
    let incoming: Project;
    try {
      incoming = parseProject(req.body);
    } catch (e) {
      touch();
      throw e;
    }
    // The one sorted serialization of a save: it tells an edit from a view change, a conflict from a merge, and stays as the key of what gets written.
    const incomingKey = contentKeyOf(incoming);
    // An edit (not just the playhead or the selection) counts as activity.
    if (incomingKey !== contentKeyOf(lp.project)) touch();
    await syncFromDisk();
    // The editor sends the content key of the version it edited from. If
    // the project file changed since (an agent), only its editor state (playhead,
    // marks, selection…) is taken; a content edit is refused with the current
    // project, so the agent's work is never overwritten.
    const base = req.get("x-chris-base");
    if (base && base !== contentKeyOf(lp.project)) {
      if (incomingKey !== base) throw new HttpError(409, t("server.conflict"), snapshot());
      const merged = withEditor(lp.project, incoming.editor);
      if (fileError) {
        lp = { ...lp, project: merged };
        res.json(snapshot());
      } else res.json(await commitProject(merged, "put"));
      return;
    }
    if (fileError && base && incomingKey === base) {
      // The file on disk is broken (maybe being written): keep view-only changes in memory.
      lp = { ...lp, project: incoming };
      res.json(snapshot());
      return;
    }
    const snap = await commitProject(incoming, "put", client);
    if (!client) {
      res.json(snap);
      return;
    }
    // Stored as sent: the project does not travel back.
    const { project: _project, ...state } = snap;
    res.json({ ...state, key: contentKeyOf(lp.project) } satisfies SaveAck);
  }

  app.put(
    "/api/editor",
    wrap((req, res) => exclusive(() => putEditor(req, res))),
  );

  /**
   * The editor state alone (playhead, marks, selection, zoom, panel…): what the
   * editor sends when nothing else changed. It still goes into the project
   * file (agents read it there), with one serialization; the project is not
   * sent, not validated again (its content is the validated one we hold), the
   * files are left alone and the other windows get a small event.
   */
  async function putEditor(req: Request, res: Response): Promise<void> {
    const parsed = EditorStateSchema.nullish().safeParse((req.body as { editor?: unknown } | undefined)?.editor);
    if (!parsed.success) throw new ProjectValidationError(parsed.error.issues.map((i) => ({ path: ["editor", ...i.path.map(String)].join("."), message: i.message })));
    const editor = parsed.data ?? undefined;
    // An agent may have written the file since the last look: its version is the one that takes the editor state.
    await syncFromDisk();
    const key = contentKeyOf(lp.project);
    const base = req.get("x-chris-base");
    if (base && base !== key) {
      // Not the version this editor has: as with a whole-project save, it gets
      // the newer project back with its editor state in it, and so does every window.
      const merged = withEditor(lp.project, editor);
      if (fileError) lp = { ...lp, project: merged };
      const snapshotNow = fileError ? snapshot() : await commitProject(merged, "put");
      res.json({ key, snapshot: snapshotNow } satisfies EditorSaved);
      return;
    }
    if (stableJson(editor ?? null) !== stableJson(lp.project.editor ?? null)) {
      const project = withEditor(lp.project, editor);
      // A broken file on disk (maybe being written): the editor state stays in memory, as a view-only save does.
      if (fileError) lp = { ...lp, project };
      else {
        await storeProject(project);
        broadcast({ type: "editor", editor: editor ?? null, key }, req.get("x-chris-client") || undefined);
      }
    }
    retryProxies();
    res.json({ key } satisfies EditorSaved);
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
        // Written here: the next snapshot reads the file again, whether or not the watcher has said so yet.
        captionRead = null;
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
      res.json(snapshot());
    }),
  );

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

  function startRender(o: { draft: boolean; output?: string; range?: { start: number; end: number }; performance?: PerformanceMode; advanced?: RenderAdvanced }): JobSummary {
    const snap = lp;
    return jobs.add("render", o.draft ? "render (draft)" : "render", ({ progress, signal }) =>
      render(snap, {
        voiceFile: (c, info, signal) => voices.ensure(c, info, signal),
        cutoutFile: (c, info, signal) => cutouts.ensure(c, info, signal),
        cutoutImage: (info, signal) => cutouts.ensureImage(info, signal),
        output: o.output,
        draft: o.draft,
        range: o.range,
        performance: o.performance,
        advanced: o.advanced,
        probeCache: probes,
        signal,
        onProgress: (f, stage) => progress(f, stage),
      }),
    );
  }

  app.post("/api/render", (req, res) => {
    const b = (req.body ?? {}) as RenderRequest;
    const r = b.range;
    const range =
      r && Number.isFinite(r.start) && Number.isFinite(r.end) && r.end > r.start ? { start: Number(r.start), end: Number(r.end) } : undefined;
    const output = typeof b.output === "string" && b.output.trim() ? b.output.trim() : undefined;
    if (b.performance !== undefined && !isPerformanceMode(b.performance)) return void res.status(400).json({ error: `desempenho desconhecido: ${String(b.performance)}` });
    const advanced = cleanAdvanced(b.advanced);
    if ("error" in advanced) return void res.status(400).json({ error: advanced.error });
    res.status(202).json(startRender({ draft: !!b.draft, output, range, performance: b.performance, advanced }));
  });

  app.get("/api/render/defaults", (_req, res) => {
    const d: RenderDefaults = { final: path.resolve(lp.dir, lp.project.render.output), draft: path.resolve(lp.dir, "out", "draft.mp4"), sep: path.sep };
    res.json(d);
  });

  // Google Drive (export target and project import).
  const driveSvc = createDriveService({ settings, fetch: opts.googleFetch ?? netFetch, openExternal: opts.openExternal, ...opts.drive });
  driveSvc.auth.on("change", () => broadcast({ type: "drive" }));
  registerDriveRoutes(app, driveSvc, { jobs });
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
        provider: q.provider === "openverse" ? "openverse" : "incompetech",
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
      const rel = await recursos.download(catalog, String(req.body?.id ?? ""));
      recursosChanged();
      const assetId = req.body?.import ? await importRecurso(rel) : undefined;
      res.status(201).json({ path: rel, assetId });
    }),
  );

  // ---------- user settings ----------

  const elevenFetch = opts.elevenLabsFetch ?? netFetch;
  registerSettingsRoutes(app, {
    settings,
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
  const whisperModel = new WhisperModel({ dir: path.join(path.dirname(settings.file), "whisper"), ...opts.whisper });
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
    emit: (ev) => {
      broadcast(ev);
      // A new transcript is better speech for the ducking.
      if (ev.type === "transcript") void speechIndex.sync().then(() => broadcast({ type: "project", reason: "speech", snapshot: snapshot() }));
    },
  });
  registerTranscriptRoutes(app, transcripts);

  // ---------- chat with Claude ----------

  const chat = new ChatSession(
    {
      dir: () => lp.dir,
      project: () => lp.project,
      describe: () => {
        const s = snapshot();
        return { file: s.file, timeline: s.timeline, media: s.media, missing: s.missing, error: s.error };
      },
      projectFile: () => lp.file,
      moment: (t) => {
        let tl = null;
        try {
          tl = resolveTimeline(lp.project, media, { skipMissing: true });
        } catch {
          /* described as unavailable */
        }
        return describeMoment(lp.project, tl, t);
      },
      findPhrase: (q) => findPhrase(lp.project, q),
      playhead: () => lp.project.editor?.playhead ?? 0,
      setProject: (next) => setProject(next, "chat"),
      importFiles,
      captureWindow: opts.captureWindow,
      skills: () => ({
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
      script: async () => {
        const scripts: ScriptSources = new Map();
        for (const id of new Set(lp.project.clips.map((c) => c.asset))) {
          const b = await scriptBundle(id);
          if (b) scripts.set(id, b);
        }
        return { sources: media, scripts };
      },
      transcript: async (assetId) => {
        if (!lp.project.assets.some((a) => a.id === assetId)) throw new TranscriptError(404, t("server.assetMissing", { assetId: assetId }));
        return { bundle: await transcripts.read(assetId), job: transcripts.job(assetId) };
      },
      memoryFiles: () => memoryFiles(path.dirname(settings.file), lp.dir),
      readMemory: async () => {
        const f = memoryFiles(path.dirname(settings.file), lp.dir);
        return { global: await readMemory(f.global), project: await readMemory(f.project) };
      },
      extraDirs: () => [recursos.dir, os.tmpdir()],
      frame: async (t) => {
        const out = path.join(lp.dir, CACHE_DIR, `chat-frame-${Date.now()}-${randomUUID().slice(0, 8)}.png`);
        const fps = lp.project.format.fps;
        await render(lp, { still: true, draft: true, output: out, range: { start: t, end: t + 1 / fps }, probeCache: probes });
        try {
          return await readFile(out);
        } finally {
          await rm(out, { force: true });
        }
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
  let serverUrl: string | undefined;
  // The editor's tools for ACP agents (MCP over HTTP, with the chat's token).
  app.all("/mcp/editor", (req, res, next) => {
    chat.handleMcp(req, res).catch(next);
  });
  // After a turn the agent may have edited animation files or the memories.
  let wasBusy = false;
  const onChat = (busy: boolean) => {
    if (wasBusy && !busy) {
      void checkHyperframes().catch(() => {});
      broadcast({ type: "memory" });
    }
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
      const text = String(req.body?.text ?? "").trim();
      if (!text) throw new HttpError(400, "mensagem vazia");
      if ((await chat.state()).busy) throw new HttpError(409, t("server.chatBusy"));
      const files = Array.isArray(req.body?.files) ? (req.body.files as unknown[]).filter((f): f is string => typeof f === "string" && !f.includes("..")).slice(0, 20) : [];
      void chat.send(text, req.body?.context, files).catch((e: Error) => broadcast({ type: "error", message: e.message }));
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
      res.status(201).json({ path: path.relative(lp.dir, file).split(path.sep).join("/"), name: path.basename(file), size: (await stat(file)).size });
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
  app.post("/api/chat/screen", chatAction((b) => chat.useScreen(b.screen === "text" ? "text" : "timeline")));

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

  const server = createServer(app);
  server.on("upgrade", (req, socket, head) => {
    if (req.url?.startsWith("/api/events")) {
      wss.handleUpgrade(req, socket, head, (ws) => {
        const client = new URL(req.url ?? "", "http://localhost").searchParams.get("client");
        if (client) socketClient.set(ws, client);
        // No snapshot inside: the page reads GET /api/project itself.
        ws.send(JSON.stringify({ type: "project", reason: "hello" }));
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
  if (opts.log !== false) console.log(`ChrisCut servindo ${lp.file}\n→ ${url}`);

  return {
    url,
    server,
    close: async () => {
      clearInterval(hfTimer);
      void disposeRemotionBuilds();
      sequenceRoutes.close();
      clearInterval(idleTimer);
      clearTimeout(hfWatchTimer);
      for (const h of hfWatchers.values()) {
        h.w.close();
        h.stop();
      }
      captionWatch?.w.close();
      driveSvc.auth.cancel();
      agentRoutes.close();
      chat.dispose();
      watcher?.close();
      for (const j of jobs.list()) jobs.cancel(j.id);
      for (const c of wss.clients) c.terminate();
      await new Promise<void>((r) => server.close(() => r()));
      // Last: the probe results still to be written, then nothing more goes to the project's cache folder.
      await probes.close();
    },
  };
}
