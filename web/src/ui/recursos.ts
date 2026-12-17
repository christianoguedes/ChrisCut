/**
 * The Library tab ("recursos" in the code): the person's own reusable media,
 * shared by every project, in a folder of this computer shown as it is on disk
 * (src/server/recursos.ts). Folders open and close; "+" adds files (always
 * copied) or makes a folder; files and folders are renamed, moved by dragging
 * onto a folder, deleted. "Use" (and a drop on the timeline) puts ONE clip at
 * the playhead with the preset the file carries (src/core/place-recurso.ts);
 * "Comes with…" edits that preset (recurso-dialog.ts).
 */
import { iconButton, inlineIcon, setIcon } from "./icons.js";
import type { RecursoFolder, RecursoItem, RecursosAddResult, RecursosState } from "../../../src/server/types.js";
import { api } from "../api.js";
import { desktop } from "../desktop.js";
import type { EditorStore } from "../state/store.js";
import { fmtBytes, fmtDuration, h } from "./dom.js";
import { pickFiles, pickFolder } from "./filebrowser.js";
import { openMenu, type MenuItem } from "./menu.js";
import { placeMusic, placeRecurso, type PlaceOptions } from "../../../src/core/place-recurso.js";
import type { ResolvedPreset, ResourcePreset } from "../../../src/core/resource-preset.js";
import { flatFolders, flatItems, matches } from "../../../src/core/resources-text.js";
import { CHROMA_PRESETS } from "../../../src/schema/project.js";
import { player } from "./player.js";
import { t, tn } from "../../../src/i18n/index.js";
import { openRecursoDialog, presetLabels } from "./recurso-dialog.js";
import { showAdded } from "./recurso-added.js";

export interface RecursosEnv {
  time(): number;
  duration(): number;
  message(text: string, kind?: "error" | "warn" | "info"): void;
  /** Switches the left panel to another tab ("musicas" for the free music). */
  showTab?(tab: string): void;
}

export const RECURSO_MIME = "application/x-chris-recurso";
const OPEN_KEY = "chrisCut.recOpen";

/** Resolves when the server's snapshot with this asset (and its media info) reached the store. */
function waitForMedia(store: EditorStore, assetId: string, timeoutMs = 20_000): Promise<void> {
  if (store.media[assetId]) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      off();
      reject(new Error(t("recursos.readTimeout")));
    }, timeoutMs);
    const off = store.on(() => {
      if (store.media[assetId]) {
        clearTimeout(timer);
        off();
        resolve();
      }
    });
  });
}

const lastSegment = (p: string) => p.split("/").pop() ?? "";
const join = (folder: string, name: string) => (folder ? `${folder}/${name}` : name);
const parentOf = (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");

/** What `useRecurso` needs of an item (and of the sound that plays with it). */
export interface UsableItem {
  path: string;
  preset?: ResolvedPreset;
  folder: string;
  companion?: { path: string; preset?: ResolvedPreset };
}

/** Adds a library file to the project and puts ONE clip at the playhead (or where it was dropped). One store.apply: one undo. */
export async function useRecurso(store: EditorStore, env: RecursosEnv, it: UsableItem, extra: Pick<PlaceOptions, "trackId" | "start"> = {}): Promise<void> {
  try {
    await store.flush();
    const { assetId } = await api.recursosImport(it.path);
    const withId = it.companion ? (await api.recursosImport(it.companion.path)).assetId : undefined;
    await waitForMedia(store, assetId);
    if (withId) await waitForMedia(store, withId);
    const { project, clipId } = placeRecurso(store.project, store.media, {
      assetId,
      playhead: env.time(),
      preset: it.preset,
      trackName: lastSegment(it.folder) || undefined,
      ...(withId ? { with: { assetId: withId, preset: it.companion?.preset } } : {}),
      ...extra,
    });
    if (store.apply(project)) store.select({ kind: "clip", id: clipId });
  } catch (e) {
    env.message((e as Error).message, "error");
  }
}

/** The Music tab: a downloaded track as the background of the whole video. */
export async function useMusic(store: EditorStore, env: RecursosEnv, path: string): Promise<void> {
  try {
    await store.flush();
    const { assetId } = await api.recursosImport(path);
    await waitForMedia(store, assetId);
    const { project, clipId } = placeMusic(store.project, store.media, { assetId, duration: env.duration() });
    if (store.apply(project)) store.select({ kind: "clip", id: clipId });
  } catch (e) {
    env.message((e as Error).message, "error");
  }
}

/** A menu of the library's folders (two levels); resolves with the chosen folder (path and label), or null. */
export async function pickLibraryFolder(x: number, y: number): Promise<{ path: string; label: string } | null> {
  let state: RecursosState;
  try {
    state = await api.recursos();
  } catch {
    return null;
  }
  return new Promise((resolve) => {
    let chosen = false;
    const pick = (path: string, label: string) => {
      chosen = true;
      resolve({ path, label });
    };
    const items: MenuItem[] = [{ label: state.root.name, icon: "folder", run: () => pick("", state.root.name) }];
    for (const f of state.root.folders) {
      items.push({ label: `  ${f.name}`, icon: "folder", run: () => pick(f.path, f.name) });
      for (const g of f.folders) items.push({ label: `    ${g.name}`, run: () => pick(g.path, `${f.name} › ${g.name}`) });
    }
    openMenu(x, y, items);
    // The menu closes without a choice: nothing.
    const done = () => setTimeout(() => !chosen && resolve(null), 0);
    document.addEventListener("pointerdown", done, { once: true, capture: true });
    document.addEventListener("keydown", (e) => e.key === "Escape" && done(), { once: true });
  });
}

/** After an add: what was noticed (a key colour) or found twice is shown; otherwise nothing. */
async function afterAdd(r: RecursosAddResult, env: RecursosEnv, again: (names: string[]) => Promise<void>): Promise<void> {
  if (!r.noticed?.length && !r.duplicates?.length) return;
  showAdded(r, { message: env.message, again });
}

export class RecursosPanel {
  private root = h("div", { class: "rec" });
  private head = h("div", { class: "rec-head" });
  private body = h("div", { class: "rec-body" });
  private search = h("input", { type: "search", class: "rec-search", placeholder: t("recursos.search"), spellcheck: false });
  private state: RecursosState | null = null;
  private open: Set<string>;
  private openKnown: boolean;
  private target = "";
  private query = "";
  private loading: Promise<void> | null = null;

  constructor(
    host: HTMLElement,
    private readonly store: EditorStore,
    private readonly env: RecursosEnv,
  ) {
    let saved: string[] | null = null;
    try {
      const v = JSON.parse(localStorage.getItem(OPEN_KEY) ?? "null") as unknown;
      if (Array.isArray(v)) saved = v.map(String);
    } catch {
      /* none */
    }
    this.open = new Set(saved ?? []);
    this.openKnown = !!saved;
    this.search.addEventListener("input", () => {
      this.query = this.search.value;
      this.render();
    });
    this.root.append(this.head, this.body);
    host.appendChild(this.root);
    player.on(() => this.updatePlayButtons());
    this.dropTarget(this.body, () => this.target);
    // Dragging an item onto the head (or the empty body) moves it to the root.
    this.head.addEventListener("dragover", (e) => {
      if (e.dataTransfer?.types.includes(RECURSO_MIME)) e.preventDefault();
    });
    this.head.addEventListener("drop", (e) => {
      const rec = e.dataTransfer?.getData(RECURSO_MIME);
      if (!rec) return;
      e.preventDefault();
      void this.moveInto(JSON.parse(rec) as { path: string }, "");
    });
  }

  /** Reads the folder again. */
  load(): Promise<void> {
    this.loading = (async () => {
      try {
        this.state = await api.recursos();
        if (!this.openKnown) {
          for (const f of this.state.root.folders) this.open.add(f.path);
          this.openKnown = true;
        }
        if (this.target && !flatFolders(this.state.root).some((f) => f.path === this.target)) this.target = "";
        this.render();
      } catch (e) {
        this.body.replaceChildren(h("p", { class: "hint" }, t("recursos.openError", { message: (e as Error).message })));
      }
    })();
    return this.loading;
  }

  /** The loaded item at this path (loads the folder first when needed). */
  async itemOf(path: string): Promise<UsableItem | undefined> {
    if (!this.state) await (this.loading ?? this.load());
    const items = this.state ? flatItems(this.state.root) : [];
    const it = items.find((x) => x.path === path);
    if (!it) return undefined;
    return this.usable(it);
  }

  private usable(it: RecursoItem): UsableItem {
    const items = this.state ? flatItems(this.state.root) : [];
    const w = it.with ? items.find((x) => x.path === it.with && x.kind === "audio") : undefined;
    return { path: it.path, preset: it.preset, folder: it.folder, ...(w ? { companion: { path: w.path, preset: w.preset } } : {}) };
  }

  private saveOpen(): void {
    try {
      localStorage.setItem(OPEN_KEY, JSON.stringify([...this.open]));
    } catch {
      /* private mode */
    }
  }

  private render(): void {
    const s = this.state;
    if (!s) return;
    const add = iconButton("plus", t("recursos.addTip2"), (e) => this.addMenu(e), { cls: "sm rec-add" });
    const dir = iconButton("folder", `${s.dir}\n${t("recursos.dirTip")}`, (e) => this.dirMenu(e), { cls: "sm flat rec-dir" });
    this.head.replaceChildren(...[this.search, s.truncated ? inlineIcon("warning", 14, t("recursos.truncated")) : null, add, dir].filter((x): x is HTMLElement => !!x));
    const rows: HTMLElement[] = [];
    if (this.query.trim()) {
      for (const it of flatItems(s.root)) if (matches(it, this.query)) rows.push(this.item(it, 0, true));
    } else {
      const walk = (f: RecursoFolder, depth: number) => {
        for (const sub of f.folders) {
          rows.push(this.folderRow(sub, depth));
          if (this.open.has(sub.path)) walk(sub, depth + 1);
        }
        for (const it of f.items) rows.push(this.item(it, depth, false));
      };
      walk(s.root, 0);
    }
    if (!s.total) rows.push(h("p", { class: "rec-empty" }, t("recursos.emptyAll")));
    this.body.replaceChildren(...rows);
  }

  private count(f: RecursoFolder): number {
    return f.items.length + f.folders.reduce((n, g) => n + this.count(g), 0);
  }

  private folderRow(f: RecursoFolder, depth: number): HTMLElement {
    const open = this.open.has(f.path);
    const toggle = h(
      "button",
      {
        class: "rec-toggle",
        "aria-expanded": String(open),
        onclick: () => {
          if (open) this.open.delete(f.path);
          else this.open.add(f.path);
          this.target = f.path;
          this.saveOpen();
          this.render();
        },
      },
      inlineIcon(open ? "down" : "nextFrame", 12),
      inlineIcon("folder", 14),
      h("span", { class: "rec-fname" }, f.name),
    );
    const badge = this.presetBadge(f.own);
    const row = h(
      "div",
      { class: `rec-folder${this.target === f.path ? " sel" : ""}`, "data-path": f.path, style: `padding-left:${depth * 14}px`, title: f.note ?? "" },
      toggle,
      badge,
      h("span", { class: "count" }, String(this.count(f))),
      h("span", { class: "spacer" }),
      iconButton("plus", t("recursos.addHere"), () => void this.addFiles(f.path), { cls: "sm flat rec-folder-add" }),
      iconButton("more", t("recursos.moreTip"), (e) => this.folderMenu(f, e), { cls: "sm flat rec-more" }),
    );
    row.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      this.folderMenu(f, e);
    });
    this.dropTarget(row, () => f.path, true);
    return row;
  }

  /** A small mark of what a file (or folder) comes with: the key colour, else a sparkle; the list in its tooltip. */
  private presetBadge(p: ResolvedPreset | ResourcePreset | undefined): HTMLElement | null {
    if (!p || !Object.keys(p).length) return null;
    const tip = presetLabels(p).join(" · ");
    if (p.chromaKey) {
      const c = p.chromaKey.color ?? "green";
      return h("span", { class: "rec-swatch", "data-tip": tip, style: `background:${CHROMA_PRESETS[c as keyof typeof CHROMA_PRESETS] ?? c}` });
    }
    return inlineIcon("sparkle", 12, tip);
  }

  private thumb(it: RecursoItem): HTMLElement {
    const url = api.recursoUrl(it.path);
    if (it.kind === "image") return h("img", { class: "rec-thumb", src: url, alt: "", loading: "lazy" });
    if (it.kind === "video") {
      const v = h("video", { class: "rec-thumb", src: `${url}#t=0.5`, muted: true, preload: "metadata", playsInline: true, loop: true });
      v.addEventListener("mouseenter", () => void v.play().catch(() => {}));
      v.addEventListener("mouseleave", () => v.pause());
      return v;
    }
    if (it.kind === "animation") return h("span", { class: "rec-thumb anim" }, inlineIcon("motion", 22));
    return iconButton(player.playing(`rec:${it.path}`) ? "pause" : "play", t("recursos.listen"), () => player.toggle(`rec:${it.path}`, url, it.name), {
      cls: "rec-thumb play",
      data: { key: `rec:${it.path}` },
    });
  }

  private item(it: RecursoItem, depth: number, flat: boolean): HTMLElement {
    const meta = [
      flat && it.folder ? it.folder : "",
      it.duration ? fmtDuration(it.duration) : "",
      it.width && it.kind !== "audio" ? `${it.width}×${it.height}` : "",
      it.license ?? "",
      it.assetId ? t("recursos.inProject") : "",
      !it.kind ? t("recursos.invalid") : it.size ? fmtBytes(it.size) : "",
    ].filter(Boolean);
    const off = !it.kind || !!it.unavailable;
    const use = h("button", { class: "btn sm rec-use", disabled: off, onclick: () => void useRecurso(this.store, this.env, this.usable(it)) }, t("music.use"));
    const tip = it.unavailable ? t("recursos.needsRemotion") : t("recursos.itemTip", { path: it.path, credit: it.credit ? t("recursos.credit", { credit: it.credit }) : "" });
    const row = h(
      "div",
      { class: `rec-item${it.unavailable ? " off" : ""}`, draggable: "true", "data-path": it.path, title: tip, style: `margin-left:${depth * 14}px` },
      this.thumb(it),
      h("div", { class: "txt" }, h("div", { class: "name" }, h("span", {}, it.name), this.presetBadge(it.preset)), h("div", { class: "meta" }, meta.join(" · "))),
      h("div", { class: "acts" }, use, iconButton("more", t("recursos.moreTip"), (e) => this.itemMenu(it, e), { cls: "sm flat rec-more" })),
    );
    row.addEventListener("dragstart", (e) => {
      e.dataTransfer!.setData(RECURSO_MIME, JSON.stringify({ path: it.path }));
      e.dataTransfer!.effectAllowed = "copyMove";
    });
    row.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      this.itemMenu(it, e);
    });
    row.addEventListener("dblclick", (e) => {
      if ((e.target as HTMLElement).closest("button")) return;
      this.openDialog({ item: it });
    });
    this.dropTarget(row, () => it.folder, false);
    return row;
  }

  private openDialog(target: { item: RecursoItem } | { folder: RecursoFolder }): void {
    if (!this.state) return;
    openRecursoDialog(target, { store: this.store, state: this.state, reload: () => this.load(), message: this.env.message });
  }

  private itemMenu(it: RecursoItem, e: MouseEvent): void {
    openMenu(e.clientX, e.clientY, [
      { label: t("recursos.menuUse"), icon: "plus", disabled: !it.kind || !!it.unavailable, run: () => void useRecurso(this.store, this.env, this.usable(it)) },
      { label: t("recursos.comesWithMenu"), icon: "sparkle", run: () => this.openDialog({ item: it }) },
      { label: t("recursos.menuRename"), icon: "pencil", run: () => void this.rename(it.path, it.name, true) },
      "-",
      { label: t("recursos.menuDelete"), icon: "trash", danger: true, run: () => void this.removeItem(it) },
    ]);
  }

  private folderMenu(f: RecursoFolder, e: MouseEvent): void {
    this.target = f.path;
    openMenu(e.clientX, e.clientY, [
      { label: t("recursos.menuAddFiles"), icon: "plus", run: () => void this.addFiles(f.path) },
      { label: t("recursos.menuNewFolder"), icon: "folder", run: () => void this.newFolder(f.path) },
      { label: t("recursos.comesWithMenu"), icon: "sparkle", run: () => this.openDialog({ folder: f }) },
      { label: t("recursos.menuRename"), icon: "pencil", run: () => void this.rename(f.path, f.name, false) },
      "-",
      { label: t("recursos.menuDelete"), icon: "trash", danger: true, run: () => void this.removeFolder(f) },
    ]);
  }

  private addMenu(e: MouseEvent): void {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    openMenu(r.left, r.bottom + 2, [
      { label: t("recursos.menuFiles"), icon: "plus", run: () => void this.addFiles(this.target) },
      { label: t("recursos.menuNewFolder"), icon: "folder", run: () => void this.newFolder(this.target) },
      { label: t("recursos.menuAnimFile"), icon: "motion", run: () => void this.addAnimation(false) },
      { label: t("recursos.menuAnimFolder"), icon: "motion", run: () => void this.addAnimation(true) },
      ...(this.env.showTab ? (["-", { label: t("recursos.menuMusic"), icon: "audio", run: () => this.env.showTab!("musicas") }] as MenuItem[]) : []),
    ]);
  }

  private dirMenu(e: MouseEvent): void {
    const s = this.state;
    if (!s) return;
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    openMenu(r.left, r.bottom + 2, [
      ...(desktop?.showInFolder ? [{ label: t("recursos.menuReveal"), icon: "folder", run: () => void desktop!.showInFolder(s.dir) }] : []),
      { label: t("recursos.menuReload"), icon: "refresh", run: () => void this.load() },
      ...(s.fixed
        ? []
        : ([
            "-",
            { label: t("recursos.menuChangeDir"), icon: "folder", run: () => void this.changeDir() },
            ...(s.isDefault ? [] : [{ label: t("recursos.menuDefaultDir"), run: () => void this.setDir("") }]),
          ] as MenuItem[])),
    ]);
  }

  private async changeDir(): Promise<void> {
    const chosen = await pickFolder({ title: t("recursos.chooseDir"), ok: t("common.choose"), start: this.state?.dir });
    if (chosen) await this.setDir(chosen);
  }

  private async setDir(dir: string): Promise<void> {
    try {
      await api.saveSettings({ recursosDir: dir });
      this.target = "";
      await this.load();
    } catch (e) {
      this.env.message((e as Error).message, "error");
    }
  }

  private async run(fn: () => Promise<unknown>): Promise<void> {
    try {
      await fn();
    } catch (e) {
      this.env.message((e as Error).message, "error");
    }
  }

  private async addFiles(folder: string): Promise<void> {
    const paths = await pickFiles({ title: t("recursos.addTo"), ok: t("recursos.add") });
    if (!paths.length) return;
    await this.run(async () => {
      const r = await api.recursosAdd(folder, paths);
      this.open.add(folder);
      this.saveOpen();
      await afterAdd(r, this.env, async (names) => {
        const again = paths.filter((p) => names.includes(p.split(/[\\/]/).pop() ?? ""));
        if (again.length) await api.recursosAdd(folder, again, true);
      });
    });
  }

  private async addAnimation(folder: boolean): Promise<void> {
    const paths = folder ? [await pickFolder({ title: t("recursos.addTo"), ok: t("recursos.add") })].filter((x): x is string => !!x) : await pickFiles({ title: t("recursos.addTo"), ok: t("recursos.add") });
    for (const p of paths) await this.run(() => api.recursosAddAnimation(this.target, p));
  }

  private async newFolder(parent: string): Promise<void> {
    const name = prompt(t("recursos.newFolderName"))?.trim();
    if (!name) return;
    await this.run(async () => {
      const r = await api.recursosFolder(join(parent, name));
      if (parent) this.open.add(parent);
      this.target = r.path;
      this.saveOpen();
    });
  }

  private async rename(path: string, current: string, isFile: boolean): Promise<void> {
    let name = prompt(t("recursos.renameTo"), current)?.trim();
    if (!name || name === current) return;
    if (isFile) {
      const ext = /\.[^.]+$/.exec(current)?.[0] ?? "";
      if (ext && !name.toLowerCase().endsWith(ext.toLowerCase())) name += ext;
    }
    const to = join(parentOf(path), name);
    await this.run(async () => {
      await api.recursosMove(path, to);
      if (!isFile && this.open.has(path)) {
        this.open.delete(path);
        this.open.add(to);
        this.saveOpen();
      }
    });
  }

  private async moveInto(it: { path: string }, folder: string): Promise<void> {
    const name = lastSegment(it.path);
    const to = join(folder, name);
    if (to === it.path || parentOf(it.path) === folder) return;
    await this.run(() => api.recursosMove(it.path, to));
  }

  private async removeItem(it: RecursoItem): Promise<void> {
    if (!confirm(t("recursos.deleteConfirm", { name: it.name, inUse: it.assetId ? t("recursos.deleteInUse") : "" }))) return;
    await this.run(() => api.recursosRemove(it.path));
  }

  private async removeFolder(f: RecursoFolder): Promise<void> {
    const n = this.count(f);
    const empty = !n && !f.folders.length;
    if (!empty && !confirm(tn("recursos.deleteFolderConfirm", n, { name: f.name }))) return;
    await this.run(() => api.recursosRemove(f.path, !empty));
  }

  /** Files dropped from the system on this element go into `folder()`; an item of the panel dropped on a folder row moves there. */
  private dropTarget(el: HTMLElement, folder: () => string, isFolder = false): void {
    const mark = (on: boolean) => {
      const f = folder();
      const row = isFolder ? el : (this.body.querySelector<HTMLElement>(`.rec-folder[data-path="${CSS.escape(f)}"]`) ?? null);
      for (const r of this.body.querySelectorAll(".rec-folder.dropping")) if (r !== row || !on) r.classList.remove("dropping");
      if (on) row?.classList.add("dropping");
    };
    el.addEventListener("dragover", (e) => {
      const types = e.dataTransfer?.types ?? [];
      if (types.includes("Files") || (isFolder && types.includes(RECURSO_MIME))) {
        e.preventDefault();
        e.stopPropagation();
        mark(true);
      }
    });
    el.addEventListener("dragleave", () => mark(false));
    el.addEventListener("drop", (e) => {
      mark(false);
      const rec = e.dataTransfer?.getData(RECURSO_MIME);
      if (rec && isFolder) {
        e.preventDefault();
        e.stopPropagation();
        void this.moveInto(JSON.parse(rec) as { path: string }, folder());
        return;
      }
      const files = [...(e.dataTransfer?.files ?? [])];
      if (!files.length) return;
      e.preventDefault();
      e.stopPropagation();
      void this.dropFiles(folder(), files);
    });
  }

  /** Files from the system: by their path in the desktop app (copied by the server), uploaded otherwise. */
  private async dropFiles(folder: string, files: File[]): Promise<void> {
    const paths: string[] = [];
    const uploads: File[] = [];
    for (const f of files) {
      const p = desktop?.pathForFile?.(f) ?? "";
      if (p) paths.push(p);
      else uploads.push(f);
    }
    const all: RecursosAddResult = { paths: [], duplicates: [], noticed: [] };
    const merge = (r: RecursosAddResult) => {
      all.paths.push(...r.paths);
      all.duplicates!.push(...(r.duplicates ?? []));
      all.noticed!.push(...(r.noticed ?? []));
    };
    if (paths.length) await this.run(async () => merge(await api.recursosAdd(folder, paths)));
    for (const f of uploads) {
      try {
        merge(await api.recursosUpload(folder, f));
      } catch (e) {
        this.env.message(`${f.name}: ${(e as Error).message}`, "error");
      }
    }
    if (folder) {
      this.open.add(folder);
      this.saveOpen();
    }
    await afterAdd(all, this.env, async (names) => {
      const againPaths = paths.filter((p) => names.includes(p.split(/[\\/]/).pop() ?? ""));
      if (againPaths.length) await api.recursosAdd(folder, againPaths, true);
      for (const f of uploads) if (names.includes(f.name)) await api.recursosUpload(folder, f, true);
    });
  }

  private updatePlayButtons(): void {
    for (const b of this.body.querySelectorAll<HTMLButtonElement>("button.play[data-key]")) setIcon(b, player.playing(b.dataset.key!) ? "pause" : "play");
  }
}
