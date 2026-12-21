/**
 * Bridge between the pages (editor and start screen) and the desktop app.
 * Exposed as window.chrisDesktop (see web/src/desktop.ts).
 */
import { contextBridge, ipcRenderer, webUtils } from "electron";

// macOS: Cmd+V / C / X in a text field go through the Edit menu. If the menu doesn't
// deliver them (no menu yet, a modal), the field gets no paste/copy/cut event: the
// main process then does the edit itself, so keys can always be pasted.
if (process.platform === "darwin") {
  const EDIT: Record<string, "paste" | "copy" | "cut"> = { v: "paste", c: "copy", x: "cut" };
  window.addEventListener(
    "keydown",
    (e) => {
      const op = EDIT[e.key.toLowerCase()];
      if (!op || !e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
      const el = e.target as HTMLElement | null;
      if (!el?.matches?.("input, textarea, [contenteditable], [contenteditable] *")) return;
      let fired = false;
      const seen = () => (fired = true);
      window.addEventListener(op, seen, { capture: true, once: true });
      setTimeout(() => {
        window.removeEventListener(op, seen, { capture: true });
        if (!fired) void ipcRenderer.invoke("edit-op", op);
      }, 60);
    },
    true,
  );
}

contextBridge.exposeInMainWorld("chrisDesktop", {
  pickFolder: (start?: string): Promise<string | null> => ipcRenderer.invoke("pick-folder", start),
  pickFiles: (o: { title?: string; filters?: { name: string; extensions: string[] }[]; multi?: boolean }): Promise<string[]> =>
    ipcRenderer.invoke("pick-files", o),
  openProject: (): Promise<void> => ipcRenderer.invoke("open-project"),
  newProject: (o?: { name: string; parent: string; aspect?: string; width?: number; height?: number; start?: "journey" | "timeline" }): Promise<{ error?: string; existing?: string }> =>
    ipcRenderer.invoke("new-project", o),
  projectsDir: (): Promise<string> => ipcRenderer.invoke("projects-dir"),
  recentInfo: (): Promise<{ file: string; name: string; dir: string; aspect: string; mtimeMs: number }[]> => ipcRenderer.invoke("recent-info"),
  forgetRecent: (file: string): Promise<void> => ipcRenderer.invoke("forget-recent", file),
  openRecent: (file: string): Promise<void> => ipcRenderer.invoke("open-recent", file),
  recent: (): Promise<string[]> => ipcRenderer.invoke("recent"),
  showInFolder: (file: string): Promise<void> => ipcRenderer.invoke("show-in-folder", file),
  // Where a file dropped on the page is on this computer ("" when it has no file on disk): it is imported in place.
  pathForFile: (file: File): string => webUtils.getPathForFile(file),
  version: (): Promise<string> => ipcRenderer.invoke("version"),
  strings: (): Promise<{ locale: string; messages: Record<string, string> }> => ipcRenderer.invoke("strings"),
  driveImport: (): Promise<void> => ipcRenderer.invoke("drive-import"),
  showStart: (): Promise<void> => ipcRenderer.invoke("show-start"),
  finishOnboarding: (): Promise<void> => ipcRenderer.invoke("finish-onboarding"),
  // Updates (start screen; the editor uses its server's /api/app-update).
  update: (): Promise<unknown> => ipcRenderer.invoke("update-state"),
  updateAction: (action: string, arg?: unknown): Promise<unknown> => ipcRenderer.invoke("update-action", action, arg),
  onUpdate: (fn: (state: unknown) => void): void => {
    ipcRenderer.on("update", (_e, state: unknown) => fn(state));
  },
  onMenu: (fn: (cmd: string) => void): void => {
    ipcRenderer.on("menu", (_e, cmd: string) => fn(cmd));
  },
});
