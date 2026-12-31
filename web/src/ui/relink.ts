/**
 * A file that left its place (moved, renamed, a disk that is not plugged in):
 * the library item and the timeline's clips are red, the preview shows a red
 * card where the picture would be, and each of the three has the same action,
 * "Locate file…": the person chooses the file and the asset points at it
 * (`POST /api/assets/:id/relink`). The other missing files found by their
 * names in that folder are linked in the same step.
 */
import type { Project } from "../../../src/schema/project.js";
import { missingAt } from "../../../src/core/missing-media.js";
import { t, tn } from "../../../src/i18n/index.js";
import { api } from "../api.js";
import type { EditorStore as Store } from "../state/store.js";
import { h } from "./dom.js";
import { pickFiles } from "./filebrowser.js";
import { inlineIcon } from "./icons.js";

type Message = (text: string, kind?: "error" | "warn" | "info") => void;

/** The file's name as the person knows it. */
export const fileNameOf = (p: Project, assetId: string): string => {
  const a = p.assets.find((x) => x.id === assetId);
  return a ? (a.path.split(/[\\/]/).pop() ?? a.name ?? a.id) : assetId;
};

/** Asks where the file is now and links the asset to it. */
export async function locateFile(store: Store, assetId: string, message: Message): Promise<void> {
  const name = fileNameOf(store.project, assetId);
  const paths = await pickFiles({ title: t("relink.title", { name }), ok: t("relink.ok") });
  if (!paths.length) return;
  try {
    const r = await api.relinkAsset(assetId, paths[0]!);
    message(r.also.length ? tn("relink.done", r.also.length + 1) : t("relink.doneOne", { name }), "info");
  } catch (e) {
    message((e as Error).message, "error");
  }
}

/** The preview's red card for a file that is not found. Lives in the viewport, over the picture. */
export class MissingCard {
  private readonly el: HTMLElement;
  private shown = "";

  constructor(
    host: HTMLElement,
    private readonly store: Store,
    private readonly locate: (assetId: string) => void,
  ) {
    this.el = h("div", { class: "missing-card", hidden: true });
    host.append(this.el);
  }

  /** Called when the time, the project or the media change; does nothing while every file is there. */
  update(time: number): void {
    const missing = this.store.snapshot.missing ?? [];
    const m = missing.length ? missingAt(this.store.project, missing, time, this.store.media) : null;
    const key = m ? `${m.clip.asset}|${m.alone}` : "";
    if (key === this.shown) return;
    this.shown = key;
    this.el.hidden = !m;
    if (!m) return this.el.replaceChildren();
    this.el.classList.toggle("strip", !m.alone);
    this.el.dataset.tip = t("relink.notFound");
    const btn = h("button", { type: "button", class: "btn sm", "data-act": "locate" }, inlineIcon("link", 13), t("relink.locate"));
    btn.onclick = () => this.locate(m.clip.asset);
    this.el.replaceChildren(inlineIcon("warning", m.alone ? 28 : 16), h("b", {}, t("relink.notFound")), h("span", { class: "missing-name" }, fileNameOf(this.store.project, m.clip.asset)), btn);
  }
}
