/**
 * Media library: the project's assets. Drag an item onto the timeline to
 * create a clip (or use "Inserir no cursor").
 *
 * Importing:
 *  - "Importar…" opens a file browser served by the local server, so files
 *    are referenced IN PLACE (a 4K original is never copied).
 *  - Dropping files from Windows Explorer onto the panel uploads a copy into
 *    <project>/media (the browser cannot reveal a dropped file's path).
 *  - One import for everything: media files are referenced in place; an
 *    animation (HyperFrames .html, Remotion .tsx/.jsx…, or a folder's
 *    remotion.chris.json) is checked by the server and copied, with every file
 *    it uses, to a folder of its own in <project>/animacoes/. They are listed
 *    apart, each as its folder, with its files.
 */
import { folderName } from "../../../src/core/folder-names.js";
import { iconButton, inlineIcon } from "./icons.js";
import { addClip, addTrack } from "../../../src/core/edit.js";
import { isAnimationAsset, type Asset, type Project } from "../../../src/schema/project.js";
import { api } from "../api.js";
import { pickFiles } from "./filebrowser.js";
import type { EditorStore } from "../state/store.js";
import { fmtDuration, h } from "./dom.js";
import { t } from "../../../src/i18n/index.js";
import { perfCount } from "../perf.js";

export interface LibraryEnv {
  time(): number;
  message(text: string, kind?: "error" | "warn" | "info"): void;
  /** Opens the transcription screen of an asset (starting the transcription when there is none). */
  transcribe(assetId: string): void;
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
        { class: "lib-drop-hint", title: t("library.dropHintTip") },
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
      const files = [...(e.dataTransfer?.files ?? [])];
      if (!files.length) return;
      e.preventDefault();
      void this.upload(files);
    });
  }

  /** Updates the "📝" badges. */
  setTranscribed(ids: Iterable<string>): void {
    this.transcribed = new Set(ids);
    this.stale = true;
    if (this.store.project) this.render();
  }

  /** Something the list shows that is not in the store changed (the transcript marks, a folder opened or closed). */
  private stale = false;

  /** What the list was last built from (see `render`). */
  private drawn: { assets: Project["assets"]; clips: Project["clips"]; used: string; state: unknown; rest: string } | null = null;

  /**
   * Builds the list again only when something it shows changed: the files,
   * which of them are in use, what the server knows about them, the
   * transcript marks or the open folders. Edits of the clips themselves (every
   * step of work on the timeline) cost one comparison here.
   */
  render(): void {
    const p = this.store.project;
    const was = this.drawn;
    // Unchanged parts of the project and of the server's state keep their objects (the store's contract), so identity is enough to skip the lists below.
    const usedKey = was?.clips === p.clips ? was.used : [...new Set(p.clips.map((c) => c.asset))].sort().join("\n");
    const state = this.store.snapshot;
    const rest = was?.state === state && was.assets === p.assets ? was.rest : JSON.stringify([p.assets.map((a) => this.store.media[a.id] ?? null), state.mediaErrors ?? null]);
    const now = { assets: p.assets, clips: p.clips, used: usedKey, state, rest };
    // An open folder lists files the server reads on request: listed again whenever the server said something new.
    const same = !!was && !this.stale && was.assets === now.assets && was.used === now.used && was.rest === now.rest && !(this.open.size && was.state !== state);
    this.drawn = now;
    if (same) return;
    this.stale = false;
    perfCount("library.render");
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
                this.stale = true;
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
      if (this.transcribed.has(a.id)) parts.push([inlineIcon("transcript", 12), "transcrito"]);
      parts.forEach((pt, i) => meta.push(...(i ? [" · "] : []), ...pt));
    } else meta.push(this.store.snapshot.mediaErrors?.[a.id] ?? t("library.missing"));
    if (isAnimationAsset(a)) meta.push(" · ", this.animMeta(a));
    const item = h(
      "div",
      {
        class: `lib-item${m ? "" : " missing"}${used.has(a.id) ? " used" : ""}`,
        draggable: "true",
        title: t("library.itemTip", { path: a.path }),
      },
      h("span", { class: "ico" }, inlineIcon(ICON[kind as keyof typeof ICON] ?? "motion", 20)),
      h(
        "div",
        { class: "txt" },
        h("div", { class: "name" }, a.name ?? a.id),
        h("div", { class: "meta" }, ...meta),
      ),
      h(
        "div",
        { class: "acts" },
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
    item.addEventListener("dragstart", (e) => {
      e.dataTransfer!.setData("application/x-chris-asset", a.id);
      e.dataTransfer!.effectAllowed = "copy";
    });
    return item;
  }

  /** The file has a transcript. */
  isTranscribed(assetId: string): boolean {
    return this.transcribed.has(assetId);
  }

  private insert(assetId: string): void {
    let p: Project = this.store.project;
    const r = addTrack(p);
    p = r.project;
    const { project, clipId } = addClip(p, this.store.media, {
      assetId,
      trackId: r.trackId,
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
