/**
 * Media library: the project's assets. Drag an item onto the timeline to
 * create a clip (or use "Inserir no cursor").
 *
 * Importing:
 *  - "Importar…" opens a file browser served by the local server, so files
 *    are referenced IN PLACE (a 4K original is never copied).
 *  - Dropping files from the system onto the panel: in the desktop app they
 *    are referenced in place too (import-drop.ts; a setting copies them
 *    instead); in a browser, which cannot reveal a dropped file's path, a copy
 *    is uploaded into <project>/media.
 *  - One import for everything: media files are referenced in place; an
 *    animation (HyperFrames .html, Remotion .tsx/.jsx…, or a folder's
 *    remotion.chris.json) is checked by the server and copied, with every file
 *    it uses, to a folder of its own in <project>/animacoes/. They are listed
 *    apart, each as its folder, with its files.
 */
import { canMulticam } from "./multicam-dialog.js";
import { folderName } from "../../../src/core/folder-names.js";
import { iconButton, inlineIcon } from "./icons.js";
import { addClip, addTrack, emptyTrack } from "../../../src/core/edit.js";
import { isAnimationAsset, type Asset, type Project } from "../../../src/schema/project.js";
import { api } from "../api.js";
import { loadThumb } from "./thumbs.js";
import { pickFiles } from "./filebrowser.js";
import { FOLDER_MAX_FILES, planDrop, readDrop } from "./import-drop.js";
import { desktop } from "../desktop.js";
import type { EditorStore } from "../state/store.js";
import { fmtDuration, h } from "./dom.js";
import { t } from "../../../src/i18n/index.js";
import { openMenu, type MenuItem } from "./menu.js";
import { syncVisualLogSlots, visualLogMenu, visualLogSlot } from "./visual-log.js";
import { startMediaDrag } from "./drag-media.js";

export interface LibraryEnv {
  time(): number;
  message(text: string, kind?: "error" | "warn" | "info"): void;
  /** Opens the transcription screen of an asset (starting the transcription when there is none). */
  transcribe(assetId: string): void;
  /** Opens the media window of a file: search in it, take a part of it into the edit (web/src/ui/media-window.ts). */
  openMedia?(assetId: string): void;
  /** Opens the Multicam window on a file (several cameras of one conversation). */
  multicam?(assetId: string): void;
  /** Asks where a missing file is now (web/src/ui/relink.ts). */
  locate?(assetId: string): void;
}

const ICON = { video: "video", image: "image", audio: "audio" } as const;
/** Scripts that become an animation folder when imported (with every file they use), and a Remotion folder's marker. */
const ANIMATION_SCRIPT = /\.(html?|tsx|jsx|ts|js|mjs)$/i;
const ANIMATION_FILE = /(\.(html?|tsx|jsx|ts|js|mjs)|(^|[\\/])remotion\.chris\.json)$/i;

export class Library {
  private root = h("div", { class: "lib" });
  private list = h("div", { class: "lib-list" });
  private uploads = h("div", { class: "lib-uploads" });
  /** Assets that have a transcript (fed by main.ts from GET /api/transcripts). */
  private transcribed = new Set<string>();
  /** Animations whose folder is open (its files listed). */
  private open = new Set<string>();

  constructor(
    host: HTMLElement,
    private readonly store: EditorStore,
    private readonly env: LibraryEnv,
  ) {
    const head = h(
      "div",
      { class: "lib-head" },
      h("b", {}, t("library.media")),
      h("span", { class: "spacer" }),
      // Icons only, each with its tooltip: one import for media and animations alike.
      iconButton("credits", t("library.creditsTip"), () => this.showCredits(), { cls: "sm", data: { act: "credits" } }),
      iconButton("plus", t("library.importTip"), () => void this.openBrowser(), { cls: "sm", data: { act: "import" } }),
    );
    this.root.append(
      head,
      this.list,
      this.uploads,
      h(
        "div",
        { class: "lib-drop-hint", title: desktop?.pathForFile ? t("importing.dropHintTip") : t("library.dropHintTip") },
        inlineIcon("upload", 12),
        h("span", {}, t("library.dropHint")),
      ),
    );
    host.appendChild(this.root);

    this.root.addEventListener("dragover", (e) => {
      if (e.dataTransfer?.types.includes("Files")) {
        e.preventDefault();
        this.root.classList.add("dropping");
      }
    });
    this.root.addEventListener("dragleave", () =>
      this.root.classList.remove("dropping"),
    );
    this.root.addEventListener("drop", (e) => {
      this.root.classList.remove("dropping");
      // Read now: a dropped file's path is only known while the event is handled.
      const dropped = readDrop(e.dataTransfer);
      if (!dropped.length) return;
      e.preventDefault();
      void this.dropped(dropped);
    });
  }

  /** Files dropped from the system: used where they are when they have a path (desktop app), uploaded otherwise. */
  private async dropped(dropped: ReturnType<typeof readDrop>): Promise<void> {
    const plan = await planDrop(dropped);
    for (const f of plan.folders) {
      if (!f.files) this.env.message(t("importing.folderEmpty", { name: f.name }), "warn");
      else if (f.capped) this.env.message(t("importing.folderCapped", { name: f.name, n: FOLDER_MAX_FILES }), "warn");
    }
    if (plan.paths.length) await this.importPaths(plan.paths);
    for (const f of plan.animations) await this.importAnimation(f);
    if (plan.upload.length) await this.upload(plan.upload);
  }

  /** Updates the "📝" badges. */
  setTranscribed(ids: Iterable<string>): void {
    this.transcribed = new Set(ids);
    if (this.store.project) this.render();
  }

  /** Brings the visual log marks up to date with the snapshot, without rebuilding the list. */
  syncVisualLog(): void {
    syncVisualLogSlots(this.list, this.store.snapshot.visualLog, this.env);
  }

  render(): void {
    const p = this.store.project;
    const used = new Set(p.clips.map((c) => c.asset));
    // The empty list already says how to add files: no second hint below it.
    this.root.classList.toggle("empty", !p.assets.length);
    if (!p.assets.length) {
      this.list.replaceChildren(
        h(
          "p",
          { class: "hint" },
          t("library.empty"),
        ),
      );
      return;
    }
    const media = p.assets.filter((a) => !isAnimationAsset(a));
    const anims = p.assets.filter((a) => isAnimationAsset(a));
    this.list.replaceChildren(
      ...media.map((a) => this.item(a, used)),
      ...(anims.length
        ? [
            h("div", { class: "lib-group" }, inlineIcon("folder", 13), h("span", {}, t("library.animations")), h("span", { class: "n" }, String(anims.length))),
            ...anims.flatMap((a) => {
              const item = this.item(a, used);
              item.classList.add("anim");
              const files = h("div", { class: "lib-files", hidden: !this.open.has(a.id) });
              if (this.open.has(a.id)) void this.loadFiles(a.id, files);
              const toggle = iconButton(this.open.has(a.id) ? "up" : "down", t("library.animFilesTip"), () => {
                if (this.open.has(a.id)) this.open.delete(a.id);
                else this.open.add(a.id);
                this.render();
              }, { cls: "sm flat", data: { act: "files" } });
              item.querySelector(".acts")!.prepend(toggle);
              return [item, files];
            }),
          ]
        : []),
    );
  }

  /** The folder of an animation (as the project stores it) and its engine. */
  private animMeta(a: Asset): string {
    const dir = a.path.replace(/\\/g, "/").split("/").slice(0, -1).join("/");
    return `${a.type === "remotion" ? "Remotion" : "HyperFrames"} · ${dir ? `${dir}/` : "./"}`;
  }

  /** Lists the files of an animation's folder, and what is wrong with it. */
  private async loadFiles(id: string, box: HTMLElement): Promise<void> {
    box.replaceChildren(h("p", { class: "hint" }, t("common.loading")));
    try {
      const r = await api.assetFiles(id);
      box.replaceChildren(
        ...r.problems.map((pr) => h("div", { class: "lib-problem" }, inlineIcon("warning", 12), h("span", {}, pr))),
        ...(r.own ? [] : [h("p", { class: "hint" }, t("library.animNotOwn"))]),
        ...r.files.map((f) => h("div", { class: `lib-file${f.path === r.entry ? " entry" : ""}`, title: `${r.folder}/${f.path}` }, h("span", { class: "p" }, f.path), h("span", { class: "s" }, fmtBytes(f.size)))),
      );
    } catch (e) {
      box.replaceChildren(h("p", { class: "hint" }, (e as Error).message));
    }
  }

  private item(a: Asset, used: Set<string>): HTMLElement {
    const m = this.store.media[a.id];
    const kind = isAnimationAsset(a) ? "animation" : (m?.kind ?? a.type);
    const meta: (string | Node)[] = [];
    if (m) {
      const parts: (string | Node)[][] = [];
      if (kind !== "audio") parts.push([`${m.width}×${m.height}`]);
      if (m.duration) parts.push([fmtDuration(m.duration)]);
      if (kind === "video") parts.push(m.proxyReady ? [inlineIcon("check", 12), "proxy"] : [t("library.proxy")]);
      if (this.transcribed.has(a.id)) parts.push([inlineIcon("transcript", 12), t("library.transcribed")]);
      parts.forEach((pt, i) => meta.push(...(i ? [" · "] : []), ...pt));
    } else meta.push(this.store.snapshot.mediaErrors?.[a.id] ?? t("library.missing"));
    if (isAnimationAsset(a)) meta.push(" · ", this.animMeta(a));
    // What is seen in the file, for the assistant: a mark, and the entries of the context menu.
    const visual = !!m && (kind === "video" || kind === "image");
    const item = h(
      "div",
      {
        class: `lib-item${m ? "" : " missing"}${used.has(a.id) ? " used" : ""}`,
        draggable: "true",
        title: t("library.itemTip", { path: a.path }),
      },
      this.picture(a, kind, !!m),
      h(
        "div",
        { class: "txt" },
        h("div", { class: "name" }, a.name ?? a.id),
        h("div", { class: "meta" }, ...meta),
      ),
      visual ? visualLogSlot(a.id, a.name ?? a.id, this.store.snapshot.visualLog?.[a.id], this.env) : null,
      h(
        "div",
        { class: "acts" },
        !m && !isAnimationAsset(a) && this.env.locate ? iconButton("link", t("relink.locate"), () => this.env.locate!(a.id), { cls: "sm flat", data: { act: "locate" } }) : null,
        m && kind !== "image" && kind !== "animation"
          ? iconButton(
              "transcript",
              this.transcribed.has(a.id) ? t("library.openTranscript") : t("library.transcribeTip"),
              () => this.env.transcribe(a.id),
              { cls: "sm flat", label: t("library.transcribe"), data: { act: "transcribe" } },
            )
          : null,
        iconButton("plus", t("library.insert"), () => this.insert(a.id), { cls: "sm flat" }),
        iconButton("close", used.has(a.id) ? t("library.inUse") : t("library.removeTip"), () => this.remove(a.id), {
          cls: "sm flat",
          disabled: used.has(a.id),
          label: t("library.remove"),
        }),
      ),
    );
    item.addEventListener("dragstart", (e) => startMediaDrag(e, a.id));
    // Several cameras of one conversation: lined up and cut by who speaks (multicam-dialog.ts).
    const multicam: MenuItem[] = this.env.multicam && canMulticam(this.store, a.id) ? [{ label: t("multicam.menu"), icon: "layers", run: () => this.env.multicam!(a.id) }] : [];
    if (visual || multicam.length)
      item.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        const search: MenuItem[] = visual && this.env.openMedia ? [{ label: t("footageUi.mediaMenu"), icon: "search", run: () => this.env.openMedia!(a.id) }] : [];
        const first: MenuItem[] = search.length || multicam.length ? [...search, ...multicam, "-"] : [];
        openMenu(e.clientX, e.clientY, [...first, ...(visual ? visualLogMenu(a.id, a.name ?? a.id, this.store.snapshot.visualLog?.[a.id], this.env) : [])]);
      });
    // A double click opens the file in the media window (not on its buttons).
    if (m && kind !== "animation" && this.env.openMedia)
      item.addEventListener("dblclick", (e) => {
        if (!(e.target as HTMLElement).closest("button")) this.env.openMedia!(a.id);
      });
    return item;
  }

  /** The item's picture: a frame of a video or the image itself; the kind's icon for a sound, an animation, or while there is no picture. */
  private picture(a: Asset, kind: string, found: boolean): HTMLElement {
    const ico = h("span", { class: "ico" }, inlineIcon(found ? (ICON[kind as keyof typeof ICON] ?? "motion") : "warning", 20));
    if (!found || (kind !== "video" && kind !== "image")) return ico;
    const img = h("img", { class: "lib-thumb", alt: "", draggable: false });
    const box = h("span", { class: "ico pic" }, img);
    // No picture (the file cannot be read as one): the icon, as before.
    img.onerror = () => box.replaceWith(ico);
    return loadThumb(img, api.footageThumbUrl(a.id, kind === "image" ? 0 : 1)) ? box : ico;
  }

  /** The file has a transcript. */
  isTranscribed(assetId: string): boolean {
    return this.transcribed.has(assetId);
  }

  private insert(assetId: string): void {
    let p: Project = this.store.project;
    // On a track of its own, so it never lands over a clip; the first file of an empty timeline takes the lowest empty track.
    let trackId = p.clips.length ? undefined : emptyTrack(p);
    if (!trackId) {
      const r = addTrack(p);
      p = r.project;
      trackId = r.trackId;
    }
    const { project, clipId } = addClip(p, this.store.media, {
      assetId,
      trackId,
      start: this.env.time(),
    });
    if (this.store.apply(project))
      this.store.select({ kind: "clip", id: clipId });
  }

  private saveToRecursos(assetId: string, e: MouseEvent): void {
    document.querySelector(".lib-menu")?.remove();
    const menu = h(
      "div",
      { class: "lib-menu" },
      h("b", {}, t("library.keepIn")),
      ...(
        [
          ["transicoes", t("cat.transitions")],
          ["logos", t("cat.logos")],
          ["vinhetas", t("cat.vinhetas")],
          ["musicas", t("cat.music")],
          ["efeitos", t("cat.effects")],
        ] as const
      ).map(([id, label]) =>
        h(
          "button",
          {
            onclick: async () => {
              menu.remove();
              try {
                await api.recursosFromAsset(id, assetId);
                this.env.message(t("library.kept", { label: label }), "info");
              } catch (err) {
                this.env.message((err as Error).message, "error");
              }
            },
          },
          label,
        ),
      ),
    );
    menu.style.left = `${e.clientX}px`;
    menu.style.top = `${e.clientY}px`;
    document.body.appendChild(menu);
    setTimeout(() => document.addEventListener("pointerdown", (ev) => !menu.contains(ev.target as Node) && menu.remove(), { once: true }));
  }

  /** Credits required by the licenses of the files used in the edit. */
  private showCredits(): void {
    const p = this.store.project;
    const used = new Set(p.clips.map((c) => c.asset));
    const withCredit = p.assets.filter((a) => a.credit && used.has(a.id));
    const text = withCredit.map((a) => a.credit).join("\n\n");
    const ta = h("textarea", { readonly: true }, text);
    const dlg = h(
      "dialog",
      { class: "credits" },
      h("header", {}, h("h2", {}, t("library.credits")), iconButton("close", t("common.close"), () => dlg.close(), { cls: "flat" })),
      h(
        "div",
        { class: "body" },
        h(
          "p",
          { class: "hint" },
          withCredit.length
            ? t("library.creditsLead")
            : t("library.creditsNone"),
        ),
        ta,
        h(
          "div",
          { class: "row end" },
          h("button", { class: "btn primary", disabled: !text, onclick: () => void navigator.clipboard.writeText(text).then(() => this.env.message(t("library.copied"), "info")) }, t("common.copy")),
        ),
      ),
    );
    dlg.addEventListener("close", () => dlg.remove());
    document.body.appendChild(dlg);
    dlg.showModal();
  }

  private remove(assetId: string): void {
    const next = structuredClone(this.store.project);
    next.assets = next.assets.filter((a) => a.id !== assetId);
    this.store.apply(next);
  }

  private async importPaths(paths: string[]): Promise<void> {
    await this.store.flush();
    try {
      await api.importPaths(paths);
    } catch (e) {
      this.env.message((e as Error).message, "error");
    }
  }

  private async upload(files: File[]): Promise<void> {
    await this.store.flush();
    for (const f of files) {
      const row = h(
        "div",
        { class: "lib-upload" },
        h("span", {}, t("library.uploading", { name: f.name })),
        h("div", { class: "bar-bg" }, h("div", { class: "bar-fg" })),
      );
      this.uploads.appendChild(row);
      const bar = row.querySelector<HTMLElement>(".bar-fg")!;
      try {
        await api.upload(
          f,
          (p) => (bar.style.width = `${Math.round(p * 100)}%`),
        );
        if (ANIMATION_SCRIPT.test(f.name)) this.env.message(t("library.animImported", { folder: `${folderName("animations")}/${f.name.replace(/\.[^.]+$/, "")}` }), "info");
      } catch (e) {
        this.env.message(`${f.name}: ${(e as Error).message}`, "error");
      }
      row.remove();
    }
  }

  private async openBrowser(): Promise<void> {
    const paths = await pickFiles({ title: t("library.importTitle"), ok: t("library.importOk") });
    // Scripts get an animation folder of their own; media files are referenced in place.
    const scripts = paths.filter((f) => ANIMATION_FILE.test(f));
    const files = paths.filter((f) => !ANIMATION_FILE.test(f));
    if (files.length) await this.importPaths(files);
    for (const f of scripts) await this.importAnimation(f);
  }

  /** An animation script or folder on this computer: checked and copied to animacoes/<name>/ by the server. */
  private async importAnimation(pathOnDisk: string): Promise<void> {
    await this.store.flush();
    try {
      const r = await api.importAnimation(pathOnDisk);
      this.env.message(t("library.animImported", { folder: r.folder }), "info");
    } catch (e) {
      this.env.message((e as Error).message, "error");
    }
  }
}

function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}
