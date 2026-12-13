/**
 * Desktop app (Electron). Runs the same local server as `chriscut serve`
 * inside the app and shows the editor in a window, so nothing else has to be
 * installed: ffmpeg comes with the installer (resources/ffmpeg).
 *
 * - Start screen (electron/start.html): new project, open project, recent ones.
 * - Project files are `<name>.chris` (JSON); legacy project.json files still open.
 *   Double click / "Abrir com": the file comes in argv (Windows) or "open-file" (macOS).
 * - The API key saved in the settings is encrypted with the operating system
 *   (safeStorage: DPAPI on Windows).
 * - Menu: Arquivo (novo, abrir, importar do Google Drive, recentes, pasta do projeto), Exibir, Ajuda.
 */
import { app, BrowserWindow, dialog, ipcMain, Menu, safeStorage, shell, type MenuItemConstructorOptions } from "electron";
import { existsSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { HOMEBREW_BIN } from "../core/ffmpeg.js";
import { createProjectFolder, findProjectFile, isProjectFile } from "../core/project-io.js";
// The servers are imported when first needed (openProject, driveImport, showOnboarding), not here: the
// editor's server pulls in most of the app's code, and the start screen should not wait for it to load.
import type { RunningServer } from "../server/server.js";
import { APP_RELEASES_URL } from "../schema/doc-version.js";
import { netFetch } from "../server/net.js";
import { followLocaleSetting } from "../server/locale.js";
import { defaultSettingsDir, fileSecretStore, UserSettings, type SecretStore } from "../server/settings.js";
import { getLocale, onLocaleChange, t } from "../i18n/index.js";
import { MESSAGES, type MessageKey } from "../i18n/messages/index.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(HERE, "..", "..");
const PRELOAD = path.join(HERE, "preload.cjs");
const START_PAGE = path.join(APP_ROOT, "electron", "start.html");
// Windows draws the title bar and taskbar from an .ico (all sizes); elsewhere the PNG.
const ICON = path.join(APP_ROOT, "build", process.platform === "win32" ? "icon.ico" : "icon.png");
const STATE_FILE = path.join(defaultSettingsDir(), "desktop.json");
const MAX_RECENT = 10;

// ffmpeg, deep-filter ("Improve voice") and whisper-cli (offline transcription) shipped with the installer.
{
  const exe = process.platform === "win32" ? ".exe" : "";
  const dir = path.join(process.resourcesPath ?? "", "ffmpeg");
  if (!process.env.CHRIS_FFMPEG && existsSync(path.join(dir, `ffmpeg${exe}`))) {
    process.env.CHRIS_FFMPEG = path.join(dir, `ffmpeg${exe}`);
    process.env.CHRIS_FFPROBE = path.join(dir, `ffprobe${exe}`);
  }
  const df = path.join(process.resourcesPath ?? "", "deep-filter", `deep-filter${exe}`);
  if (!process.env.CHRIS_DEEPFILTER && existsSync(df)) process.env.CHRIS_DEEPFILTER = df;
  // whisper-cli: the offline transcription engine (its model is downloaded in Settings).
  const wh = path.join(process.resourcesPath ?? "", "whisper", `whisper-cli${exe}`);
  if (!process.env.CHRIS_WHISPER && existsSync(wh)) process.env.CHRIS_WHISPER = wh;
}

// macOS: an app opened from the Finder or the Dock gets a minimal PATH
// (/usr/bin:/bin…), without Homebrew. Claude Code and HyperFrames need git,
// node and ffmpeg from there, as in a terminal.
if (process.platform === "darwin") {
  const parts = (process.env.PATH ?? "").split(path.delimiter).filter(Boolean);
  process.env.PATH = [...HOMEBREW_BIN.filter((d) => !parts.includes(d)), ...parts].join(path.delimiter);
}

// The preview needs WebGL2. Without a usable GPU (virtual machines, old
// drivers) Chromium no longer falls back to software rendering by itself.
app.commandLine.appendSwitch("enable-unsafe-swiftshader");
// HTML-in-Canvas: HyperFrames animations drawn live in the preview
// (web/src/engine/live-layer.ts). Electron 45 (Chromium 156) has it behind
// this flag; from Chromium 157 it is on by default and the flag is harmless.
app.commandLine.appendSwitch("enable-blink-features", "CanvasDrawElement");

/** What the start screen shows of a recent project, as read from its file when it had this size and date. */
interface RecentMeta {
  name: string;
  aspect: string;
  size: number;
  mtimeMs: number;
}

interface DesktopState {
  recent: string[];
  /** Name and format of the recent projects, so the start screen does not read every project file each time. */
  recentMeta?: Record<string, RecentMeta>;
  /** Folder the last new project went into (the start screen offers it again). */
  projectsDir?: string;
  bounds?: { x: number; y: number; width: number; height: number; maximized?: boolean };
}

let state: DesktopState = { recent: [] };
let win: BrowserWindow | null = null;
let server: RunningServer | null = null;
let currentProject: string | null = null;
/** Drive-only server for "Abrir do Google Drive" before any project is open. */
let driveServer: { url: string; close: () => Promise<void> } | null = null;
/** First-run setup server (onboarding.html) before any project is open. */
let setupServer: { url: string; close: () => Promise<void> } | null = null;
const ownUrl = (url: string) => [server, driveServer, setupServer].some((s) => !!s && url.startsWith(s.url));
let settings: UserSettings;

async function loadState(): Promise<void> {
  try {
    const saved = JSON.parse(await readFile(STATE_FILE, "utf8")) as Partial<DesktopState>;
    state = { ...saved, recent: Array.isArray(saved.recent) ? saved.recent : [] };
  } catch {
    /* first run */
  }
  state.recent = state.recent.filter((f) => existsSync(f));
}

/** Synchronous and atomic: it also runs while the window closes and the app quits. */
async function saveState(): Promise<void> {
  try {
    mkdirSync(path.dirname(STATE_FILE), { recursive: true });
    const tmp = `${STATE_FILE}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(state, null, 2));
    renameSync(tmp, STATE_FILE);
  } catch (e) {
    console.error("desktop.json:", e);
  }
}

/**
 * A secret next to the settings (`<name>.enc`), encrypted by the OS when it can
 * (Windows: DPAPI); otherwise a plain file `<name>` readable only by the user.
 * Used for the Claude API key ("anthropic-key"), the ElevenLabs key list ("elevenlabs-keys")
 * and the Google Drive secrets ("google-drive": client secret, Picker key, refresh token).
 */
function osSecretStore(name: string): SecretStore {
  const file = path.join(defaultSettingsDir(), `${name}.enc`);
  const plain = fileSecretStore(path.join(defaultSettingsDir(), name));
  return {
    async get() {
      if (safeStorage.isEncryptionAvailable() && existsSync(file)) {
        try {
          return safeStorage.decryptString(await readFile(file));
        } catch {
          return null;
        }
      }
      return plain.get();
    },
    async set(value) {
      if (!safeStorage.isEncryptionAvailable()) return plain.set(value);
      await plain.set(null);
      if (!value) return void (await rm(file, { force: true }));
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, safeStorage.encryptString(value));
    },
  };
}

// ------------------------------------------------------------------ window

/** A navigation replaced by a newer one (e.g. reload while loading) is not an error. */
function ignoreAbort(e: Error): void {
  if (!/ERR_ABORTED/.test(e.message)) dialog.showErrorBox(t("desktop.windowError"), e.message);
}

function createWindow(): BrowserWindow {
  const b = state.bounds;
  const w = new BrowserWindow({
    width: b?.width ?? 1500,
    height: b?.height ?? 920,
    x: b?.x,
    y: b?.y,
    minWidth: 1000,
    minHeight: 640,
    backgroundColor: "#16181c",
    title: "ChrisCut",
    icon: existsSync(ICON) ? ICON : undefined,
    show: false,
    webPreferences: { preload: PRELOAD, contextIsolation: true, sandbox: true },
  });
  if (b?.maximized) w.maximize();
  w.once("ready-to-show", () => w.show());
  // The fonts installed on this computer (the caption font lists): the editor's own pages get them
  // without a prompt. Every other permission keeps Electron's default (granted).
  const ses = w.webContents.session;
  ses.setPermissionCheckHandler((_wc, permission, origin) => (permission === "local-fonts" ? ownUrl(`${origin}/`) : true));
  ses.setPermissionRequestHandler((wc, permission, done) => done(permission === "local-fonts" ? ownUrl(wc.getURL()) : true));
  const remember = () => {
    if (w.isDestroyed()) return;
    state.bounds = { ...w.getNormalBounds(), maximized: w.isMaximized() };
  };
  w.on("resize", remember);
  w.on("move", remember);
  w.on("close", () => void saveState());
  // Links: pages of the editor's own server open in a window (rendered videos),
  // everything else in the browser.
  w.webContents.setWindowOpenHandler(({ url }) => {
    if (ownUrl(url)) return { action: "allow", overrideBrowserWindowOptions: { autoHideMenuBar: true } };
    void shell.openExternal(url);
    return { action: "deny" };
  });
  // The editor asks before leaving while an edit is still being saved; in a
  // browser that is the "leave page?" prompt, here a native question.
  w.webContents.on("will-prevent-unload", (e) => {
    const r = dialog.showMessageBoxSync(w, {
      type: "question",
      buttons: [t("desktop.waitSave"), t("desktop.quitAnyway")],
      defaultId: 0,
      cancelId: 0,
      message: t("desktop.stillSaving"),
    });
    if (r === 1) e.preventDefault();
  });
  // Right click on a text field: cut, copy, paste (keys are pasted, not typed).
  w.webContents.on("context-menu", (_e, params) => {
    if (!params.isEditable && !params.selectionText) return;
    const f = params.editFlags;
    Menu.buildFromTemplate([
      { role: "cut", label: t("desktop.cut"), enabled: params.isEditable && f.canCut },
      { role: "copy", label: t("desktop.copy"), enabled: f.canCopy },
      { role: "paste", label: t("desktop.paste"), enabled: params.isEditable && f.canPaste },
      { type: "separator" },
      { role: "selectAll", label: t("desktop.selectAll"), enabled: f.canSelectAll },
    ]).popup({ window: w });
  });
  w.webContents.on("will-navigate", (e, url) => {
    if (url.startsWith("file:") || ownUrl(url)) return;
    e.preventDefault();
    void shell.openExternal(url);
  });
  return w;
}

/**
 * The editor's server (most of the app's code). Imported when first needed, not with this file, so the
 * start screen shows without waiting for it; `import()` keeps it, so asking again costs nothing.
 */
const loadServer = () => import("../server/server.js");

async function showStart(o: { newProject?: boolean } = {}): Promise<void> {
  currentProject = null;
  buildMenu();
  await win?.loadFile(START_PAGE, o.newProject ? { query: { new: "1" } } : undefined).catch(ignoreAbort);
  // Once the start screen is up (and has asked for its texts and recent projects), get the server's code
  // ready in the background: the project the person picks next opens without that wait.
  if (!server) setTimeout(() => void loadServer().catch(() => {}), 1000);
}

/** The first-run setup: on the project's server when one is open, otherwise on a small server of its own. */
async function showOnboarding(): Promise<void> {
  let base: string;
  try {
    base = server
      ? server.url
      : (setupServer ??= await (await import("../server/setup-server.js")).startSetupServer({ settings, desktop: true, openExternal: (url) => void shell.openExternal(url) })).url;
  } catch (e) {
    dialog.showErrorBox(t("desktop.setup"), (e as Error).message);
    return showStart();
  }
  await win?.loadURL(`${base}/onboarding.html`).catch(ignoreAbort);
}

/** The setup is done: back to the open project, or to the start screen. */
async function finishOnboarding(): Promise<void> {
  if (currentProject && server) await win?.loadURL(server.url).catch(ignoreAbort);
  else await showStart();
}

/** Opens a project file (.chris or legacy project.json): starts the server the first time, then switches. */
async function openProject(file: string): Promise<void> {
  file = path.resolve(file);
  try {
    if (!server) {
      const { startServer } = await loadServer();
      server = await startServer({
        projectFile: file,
        port: 0,
        host: "127.0.0.1",
        log: false,
        settings,
        desktop: true,
        // Claude Code's sign-in page opens in the user's browser.
        openExternal: (url) => void shell.openExternal(url),
        // The agent's "screenshot of the interface".
        captureWindow: async () => {
          if (!win) throw new Error(t("desktop.windowClosed"));
          return (await win.webContents.capturePage()).toPNG();
        },
      });
    } else if (file !== currentProject) {
      const r = await fetch(`${server.url}/api/project/open`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ file }) });
      if (!r.ok) {
        const body = (await r.json().catch(() => ({}))) as { error?: string; code?: string };
        throw Object.assign(new Error(body.error ?? `HTTP ${r.status}`), { code: body.code });
      }
    }
  } catch (e) {
    const code = (e as { code?: unknown }).code;
    if (code === "project_too_new") {
      // A project saved by a newer ChrisCut: offer the releases page.
      const opts = {
        type: "warning" as const,
        title: t("docVersion.title"),
        message: t("docVersion.title"),
        detail: `${file}\n\n${(e as Error).message}`,
        buttons: [t("docVersion.download"), t("docVersion.cancel")],
        defaultId: 0,
        cancelId: 1,
      };
      const r = win ? await dialog.showMessageBox(win, opts) : await dialog.showMessageBox(opts);
      if (r.response === 0) void shell.openExternal(APP_RELEASES_URL);
      return;
    }
    dialog.showErrorBox(t("desktop.openFailed"), `${file}\n\n${(e as Error).message}`);
    return;
  }
  currentProject = file;
  state.recent = [file, ...state.recent.filter((f) => f !== file)].slice(0, MAX_RECENT);
  await saveState();
  app.addRecentDocument(file);
  buildMenu();
  await win?.loadURL(server.url).catch(ignoreAbort);
}

/** "Importar projeto do Google Drive": in the editor, its own dialog; on the start screen, drive.html. */
async function driveImport(): Promise<void> {
  if (currentProject && server) return send("drive-import");
  try {
    driveServer ??= await (await import("../server/google-drive.js")).startDriveServer({ settings, fetch: netFetch, openExternal: (url) => void shell.openExternal(url) });
  } catch (e) {
    dialog.showErrorBox("Google Drive", (e as Error).message);
    return;
  }
  await win?.loadURL(`${driveServer.url}/drive.html`).catch(ignoreAbort);
}

async function chooseProject(): Promise<void> {
  const r = await dialog.showOpenDialog(win!, {
    title: t("desktop.openProject"),
    properties: ["openFile"],
    filters: [
      { name: t("desktop.filterChris"), extensions: ["chris"] },
      { name: t("desktop.filterLegacy"), extensions: ["json"] },
    ],
  });
  if (!r.canceled && r.filePaths[0]) await openProject(r.filePaths[0]);
}

const ASPECTS = ["9:16", "4:5", "1:1", "16:9"] as const;
const ASPECT_RATIO: Record<(typeof ASPECTS)[number], number> = { "9:16": 9 / 16, "4:5": 4 / 5, "1:1": 1, "16:9": 16 / 9 };

/**
 * The start screen's "New project": a folder named after the project inside
 * `parent` becomes its place. A folder that already holds a project is not
 * touched: the answer names it so the page can offer to open it.
 */
async function createNamedProject(o: { name?: unknown; parent?: unknown; aspect?: unknown; width?: unknown; height?: unknown }): Promise<{ error?: string; existing?: string }> {
  const name = typeof o.name === "string" ? o.name.trim() : "";
  const parent = typeof o.parent === "string" ? o.parent.trim() : "";
  let aspect: (typeof ASPECTS)[number] = ASPECTS.find((a) => a === o.aspect) ?? "9:16";
  // "Custom": a width and a height in px; the layout follows the preset with the nearest proportion.
  let size: { width: number; height: number } | undefined;
  if (o.aspect === "custom") {
    const dim = (v: unknown) => (typeof v === "number" && Number.isInteger(v) && v >= 16 && v <= 8192 ? v : 0);
    const width = dim(o.width);
    const height = dim(o.height);
    if (!width || !height) return { error: t("start.npBadSize") };
    size = { width, height };
    const ratio = Math.log(width / height);
    aspect = [...ASPECTS].sort((a, b) => Math.abs(Math.log(ASPECT_RATIO[a]) - ratio) - Math.abs(Math.log(ASPECT_RATIO[b]) - ratio))[0];
  }
  if (!name) return { error: t("start.npNeedName") };
  if (!parent || !path.isAbsolute(parent)) return { error: t("start.npNeedFolder") };
  try {
    const r = await createProjectFolder(parent, name, aspect, { captionFont: settings.value.captionFont, captionStyle: settings.value.captionStyle, size });
    if ("existing" in r) return { existing: r.existing, error: t("start.npExists", { name }) };
    state.projectsDir = parent;
    await saveState();
    await openProject(r.file);
    return {};
  } catch (e) {
    return { error: (e as Error).message };
  }
}

/**
 * The recent projects with what the start screen shows (name, format, when it last changed).
 * A project file is only read when it changed since the last time (a long project is hundreds of
 * KB of JSON, and there are up to ten); otherwise one `stat` each, never blocking the window.
 */
async function recentInfo(): Promise<{ file: string; name: string; dir: string; aspect: string; mtimeMs: number }[]> {
  const known = state.recentMeta ?? {};
  const next: Record<string, RecentMeta> = {};
  const list = await Promise.all(
    state.recent.map(async (file) => {
      try {
        const st = await stat(file);
        let meta = known[file];
        if (typeof meta?.name !== "string" || typeof meta.aspect !== "string" || meta.size !== st.size || meta.mtimeMs !== st.mtimeMs) {
          let name = "";
          let aspect = "9:16";
          try {
            const p = JSON.parse(await readFile(file, "utf8")) as { name?: string; format?: { aspect?: string } };
            name = typeof p.name === "string" ? p.name : "";
            aspect = typeof p.format?.aspect === "string" ? p.format.aspect : aspect;
          } catch {
            /* unreadable: still listed, by its file name */
          }
          meta = { name, aspect, size: st.size, mtimeMs: st.mtimeMs };
        }
        next[file] = meta;
        const base = path.basename(file);
        const name = meta.name || (/\.chris$/i.test(base) ? base.slice(0, -6) : path.basename(path.dirname(file)));
        return [{ file, name, dir: path.dirname(file), aspect: meta.aspect, mtimeMs: st.mtimeMs }];
      } catch {
        return [];
      }
    }),
  );
  // Kept in desktop.json (written with the next save of the state, at the latest when the window closes).
  state.recentMeta = next;
  return list.flat();
}

// ------------------------------------------------------------------ menu

function send(cmd: string): void {
  win?.webContents.send("menu", cmd);
}

function buildMenu(): void {
  const inProject = !!currentProject;
  const template: MenuItemConstructorOptions[] = [
    {
      label: t("desktop.mFile"),
      submenu: [
        { label: t("desktop.mNew"), accelerator: "CmdOrCtrl+N", click: () => void showStart({ newProject: true }) },
        { label: t("desktop.mOpen"), accelerator: "CmdOrCtrl+O", click: () => void chooseProject() },
        { label: t("desktop.mDrive"), click: () => void driveImport() },
        {
          label: t("desktop.mRecent"),
          submenu: state.recent.length
            ? state.recent.map((f) => ({ label: f, click: () => void openProject(f) }))
            : [{ label: t("desktop.mNone"), enabled: false }],
        },
        { type: "separator" },
        { label: t("desktop.mShowFolder"), enabled: inProject, click: () => currentProject && shell.showItemInFolder(currentProject) },
        { label: t("desktop.mRender"), enabled: inProject, click: () => send("render") },
        { label: t("desktop.mExport"), enabled: inProject, click: () => send("export-project") },
        { label: t("desktop.mStart"), enabled: inProject, click: () => void showStart() },
        { type: "separator" },
        { label: t("desktop.mSettings"), accelerator: "CmdOrCtrl+,", enabled: inProject, click: () => send("settings") },
        { type: "separator" },
        { role: "quit", label: t("desktop.mQuit") },
      ],
    },
    {
      label: t("desktop.mView"),
      submenu: [
        { role: "reload", label: t("desktop.mReload") },
        { role: "toggleDevTools", label: t("desktop.mDevTools") },
        { type: "separator" },
        { role: "resetZoom", label: t("desktop.mResetZoom") },
        { role: "zoomIn", label: t("desktop.mZoomIn") },
        { role: "zoomOut", label: t("desktop.mZoomOut") },
        { type: "separator" },
        { role: "togglefullscreen", label: t("desktop.mFullscreen") },
      ],
    },
    {
      label: t("desktop.mHelp"),
      submenu: [
        { label: t("desktop.mShortcuts"), enabled: inProject, click: () => send("shortcuts") },
        { label: t("desktop.setup"), click: () => void showOnboarding() },
        { label: t("desktop.mDocs"), click: () => void shell.openExternal("https://github.com/christianoguedes/chriscut#readme") },
        { type: "separator" },
        { label: t("desktop.mAboutDots"), enabled: inProject, click: () => send("about") },
        { label: t("desktop.mVersion", { version: app.getVersion() }), enabled: false },
      ],
    },
  ];
  if (process.platform === "darwin") {
    // Copy/paste in text fields on macOS needs an Edit menu; on Windows it would
    // steal Ctrl+Z/Ctrl+C/Ctrl+V from the timeline, so it is left out.
    template.splice(1, 0, { role: "editMenu", label: t("desktop.mEdit") });
    // The first menu on macOS is the app's: Settings and Quit live there.
    const file = template[0].submenu as MenuItemConstructorOptions[];
    file.splice(file.length - 4, 4);
    // Help › About moves to the app menu, like on every Mac app.
    const help = template[template.length - 1].submenu as MenuItemConstructorOptions[];
    help.splice(
      help.findIndex((i) => i.label === t("desktop.mAboutDots")),
      1,
    );
    app.setAboutPanelOptions({
      applicationName: "ChrisCut",
      applicationVersion: app.getVersion(),
      copyright: "Christiano Guedes",
      credits: "https://github.com/christianoguedes/chris-editor-2000",
    });
    template.unshift({
      label: app.name,
      submenu: [
        // In a project: the editor's dialog (author, repository, licenses); on the start screen, the native panel.
        inProject ? { label: t("desktop.mAbout"), click: () => send("about") } : { role: "about", label: t("desktop.mAbout") },
        { type: "separator" },
        { label: t("desktop.mSettings"), accelerator: "Cmd+,", enabled: inProject, click: () => send("settings") },
        { type: "separator" },
        { role: "services", label: t("desktop.mServices") },
        { type: "separator" },
        { role: "hide", label: t("desktop.mHide") },
        { role: "hideOthers", label: t("desktop.mHideOthers") },
        { role: "unhide", label: t("desktop.mShowAll") },
        { type: "separator" },
        { role: "quit", label: t("desktop.mQuit") },
      ],
    });
  }
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ------------------------------------------------------------------ IPC (preload.cts)

function registerIpc(): void {
  ipcMain.handle("pick-folder", async (_e, start?: string) => {
    const r = await dialog.showOpenDialog(win!, { properties: ["openDirectory", "createDirectory"], defaultPath: start || undefined });
    return r.canceled ? null : (r.filePaths[0] ?? null);
  });
  ipcMain.handle("pick-files", async (_e, o: { title?: string; filters?: { name: string; extensions: string[] }[]; multi?: boolean }) => {
    const r = await dialog.showOpenDialog(win!, {
      title: o?.title,
      filters: o?.filters,
      properties: ["openFile", ...(o?.multi === false ? [] : (["multiSelections"] as const))],
    });
    return r.canceled ? [] : r.filePaths;
  });
  ipcMain.handle("edit-op", (e, op: string) => {
    if (op === "paste") e.sender.paste();
    else if (op === "copy") e.sender.copy();
    else if (op === "cut") e.sender.cut();
  });
  ipcMain.handle("open-project", () => chooseProject());
  ipcMain.handle("new-project", (_e, o?: { name?: unknown; parent?: unknown; aspect?: unknown; width?: unknown; height?: unknown }) =>
    o ? createNamedProject(o) : showStart({ newProject: true }),
  );
  ipcMain.handle("projects-dir", () => (state.projectsDir && existsSync(state.projectsDir) ? state.projectsDir : app.getPath("documents")));
  ipcMain.handle("recent-info", () => recentInfo());
  ipcMain.handle("forget-recent", async (_e, file: string) => {
    state.recent = state.recent.filter((f) => f !== file);
    await saveState();
  });
  ipcMain.handle("open-recent", (_e, file: string) => openProject(file));
  ipcMain.handle("recent", () => state.recent);
  ipcMain.handle("show-in-folder", (_e, file: string) => shell.showItemInFolder(file));
  ipcMain.handle("version", () => app.getVersion());
  // The start screen's texts (a file:// page without the i18n bundle).
  ipcMain.handle("strings", () => ({
    locale: getLocale(),
    messages: Object.fromEntries(Object.keys(MESSAGES).filter((k) => k.startsWith("start.")).map((k) => [k, t(k as MessageKey)])),
  }));
  ipcMain.handle("drive-import", () => driveImport());
  ipcMain.handle("show-start", () => showStart());
  ipcMain.handle("finish-onboarding", () => finishOnboarding());
}

// ------------------------------------------------------------------ start

/** macOS: a project file (.chris, or a legacy project.json) opened from the Finder or dropped on the Dock icon. */
let pendingOpen: string | null = null;
app.on("open-file", (e, file) => {
  e.preventDefault();
  if (!isProjectFile(file)) return;
  if (app.isReady() && win) void openProject(file);
  else pendingOpen = file;
});

/** A project file given on the command line (double click on a .chris file, "Abrir com"). */
const projectArg = (argv: string[]) => argv.slice(app.isPackaged ? 1 : 2).find((a) => isProjectFile(a) && existsSync(a));

// Windows: the same identity as the installer's shortcuts (electron-builder's appId), so the
// taskbar groups the window under ChrisCut's icon (not Electron's) and pins the right app.
if (process.platform === "win32") app.setAppUserModelId("com.christianoguedes.chris-editor-2000");

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", (_e, argv) => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
    const f = projectArg(argv);
    if (f) void openProject(f);
  });

  app.whenReady().then(async () => {
    await loadState();
    settings = await new UserSettings(undefined, osSecretStore("anthropic-key"), osSecretStore("elevenlabs-keys"), osSecretStore("google-drive"), osSecretStore("agent-keys"), osSecretStore("remotion-license")).load();
    // The interface language: the setting, else the system's preferred languages.
    process.env.CHRISCUT_SYSTEM_LANGS ??= app.getPreferredSystemLanguages().join(",");
    followLocaleSetting(settings);
    onLocaleChange(() => {
      buildMenu();
      // The start screen is a local page: reload it in the new language (the editor reloads itself).
      if (!currentProject && win?.webContents.getURL().startsWith("file:")) win.webContents.reload();
    });
    registerIpc();
    // The menu comes first: on macOS Cmd+C/Cmd+V/Cmd+A in text fields only work
    // through the Edit menu, and the first-run setup asks for keys to paste.
    buildMenu();
    win = createWindow();
    win.on("closed", () => (win = null));
    const f = pendingOpen ?? projectArg(process.argv);
    pendingOpen = null;
    // First run: the setup comes first (a project given on the command line still opens).
    if (f) await openProject(f);
    else if (!settings.value.onboarded) await showOnboarding();
    else await showStart();
  });


  // Closing the window quits, on macOS too: the project's server lives with it.
  app.on("window-all-closed", () => {
    void server?.close();
    void driveServer?.close();
    void setupServer?.close();
    app.quit();
  });
}
