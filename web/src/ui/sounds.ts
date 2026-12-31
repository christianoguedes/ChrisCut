/**
 * The Sounds tab of the library: Music | Effects. Each face is the catalog
 * panel (music.ts) for its kind: free catalogs first, "Create" (a sound made
 * to order, sound-maker.ts) last.
 */
import { t } from "../../../src/i18n/index.js";
import type { EditorStore } from "../state/store.js";
import { h } from "./dom.js";
import { MusicPanel, type SoundsKind } from "./music.js";
import type { SoundsEnv } from "./sound-maker.js";

export type { SoundsEnv } from "./sound-maker.js";

const FACES: { id: SoundsKind; label: () => string }[] = [
  { id: "music", label: () => t("sounds.music") },
  { id: "effects", label: () => t("sounds.effects") },
];

export class SoundsPanel {
  private root = h("div", { class: "snd" });
  private faces = new Map<SoundsKind, { host: HTMLElement; panel: MusicPanel }>();
  private face: SoundsKind = "music";
  private shown = false;

  constructor(host: HTMLElement, store: EditorStore, env: SoundsEnv) {
    const seg = h("div", { class: "seg snd-kind", role: "tablist" }, ...FACES.map((f) => h("button", { type: "button", role: "tab", "data-kind": f.id, onclick: () => this.setFace(f.id) }, f.label())));
    this.root.append(seg);
    for (const f of FACES) {
      const faceHost = h("div", { class: "snd-face", "data-face": f.id });
      this.faces.set(f.id, { host: faceHost, panel: new MusicPanel(faceHost, store, env, f.id) });
      this.root.append(faceHost);
    }
    host.appendChild(this.root);
    this.setFace("music");
  }

  /** The tab is on show: the face in front runs its first search. */
  show(): void {
    this.shown = true;
    this.faces.get(this.face)!.panel.show();
  }

  private setFace(kind: SoundsKind): void {
    this.face = kind;
    for (const b of this.root.querySelectorAll<HTMLButtonElement>(".snd-kind button")) {
      b.classList.toggle("on", b.dataset.kind === kind);
      b.setAttribute("aria-selected", String(b.dataset.kind === kind));
    }
    for (const [id, f] of this.faces) f.host.hidden = id !== kind;
    if (this.shown) this.faces.get(kind)!.panel.show();
  }
}
