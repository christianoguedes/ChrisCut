/** Bridge to the desktop app (Electron preload, see electron/preload.cjs); undefined in a browser. */
export interface DesktopBridge {
  pickFolder(start?: string): Promise<string | null>;
  pickFiles(opts: { title?: string; filters?: { name: string; extensions: string[] }[]; multi?: boolean }): Promise<string[]>;
  openProject(): Promise<void>;
  /** With a name and a parent folder: creates `<parent>/<name>/<name>.chris` and opens it; without: the start screen's new-project form. */
  newProject(o?: { name: string; parent: string; aspect?: string; width?: number; height?: number; start?: "journey" | "timeline" }): Promise<{ error?: string; existing?: string } | void>;
  showInFolder(path: string): Promise<void>;
  /** Where a file dropped on the page is on this computer; "" when it has no file on disk (dragged from another app). */
  pathForFile?(file: File): string;
  /** Opens a project file (and adds it to the recent ones). */
  openRecent?(file: string): Promise<void>;
  /** Start screen: "Abrir do Google Drive…". */
  driveImport?(): Promise<void>;
  /** Back to the start screen. */
  showStart?(): Promise<void>;
  /** The first-run setup is done: on to the start screen (or back to the open project). */
  finishOnboarding?(): Promise<void>;
  onMenu(fn: (cmd: string) => void): void;
  /** Updates, for the start screen (the editor uses its server's /api/app-update). */
  update?(): Promise<unknown>;
  updateAction?(action: "check" | "download" | "install" | "seen" | "resources" | "notes" | "page", arg?: unknown): Promise<unknown>;
  onUpdate?(fn: (state: unknown) => void): void;
}

declare global {
  interface Window {
    chrisDesktop?: DesktopBridge;
  }
}

export const desktop: DesktopBridge | undefined = window.chrisDesktop;
