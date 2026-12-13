/**
 * The preview's zoom: a magnifier button in the transport that opens a list
 * (Fit, then sizes as a percent of the frame's real size), plus Ctrl+wheel over
 * the preview. Zooming out leaves room around the frame to see and grab what is
 * outside it; zooming in makes the preview scroll. Only the size on screen
 * changes (`Engine.setZoom`), never the preview's resolution cap.
 */
import { t } from "../../../src/i18n/index.js";
import { h } from "./dom.js";
import { icon } from "./icons.js";

export interface ZoomEnv {
  get(): number | null;
  fit(): number;
  set(zoom: number | null): void;
}

const LEVELS = [0.1, 0.25, 0.5, 0.75, 1, 1.5, 2];
const pct = (z: number) => `${Math.round(z * 100)}%`;

export class PreviewZoom {
  private readonly btn: HTMLButtonElement;
  private pop: HTMLElement | null = null;

  constructor(
    host: HTMLElement,
    private readonly stage: HTMLElement,
    private readonly env: ZoomEnv,
  ) {
    this.btn = h("button", { class: "ib flat zoom-btn", type: "button", id: "previewZoom", "aria-haspopup": "menu", onclick: () => (this.pop ? this.close() : this.open()) }) as HTMLButtonElement;
    host.before(this.btn);
    stage.addEventListener("wheel", (e) => this.onWheel(e), { passive: false });
    this.update();
  }

  /** The button shows the current zoom ("Fit" or a percent). */
  update(): void {
    const z = this.env.get();
    this.btn.innerHTML = `${icon("search", 16)}<span class="zoom-name">${z === null ? t("top.zoomFit") : pct(z)}</span>`;
    const tip = t("top.zoomTip", { zoom: pct(z ?? this.env.fit()) });
    this.btn.dataset.tip = tip;
    this.btn.setAttribute("aria-label", tip);
    this.btn.dataset.zoom = z === null ? "fit" : String(z);
  }

  /** Fit, or one step in or out (Ctrl+wheel). */
  set(zoom: number | null): void {
    this.env.set(zoom);
    this.update();
    // Centre the frame when it is bigger than the area.
    requestAnimationFrame(() => {
      this.stage.scrollLeft = (this.stage.scrollWidth - this.stage.clientWidth) / 2;
      this.stage.scrollTop = (this.stage.scrollHeight - this.stage.clientHeight) / 2;
    });
  }

  step(dir: 1 | -1): void {
    const now = this.env.get() ?? this.env.fit();
    const next = dir > 0 ? LEVELS.find((l) => l > now + 1e-3) : [...LEVELS].reverse().find((l) => l < now - 1e-3);
    if (next !== undefined) this.set(next);
  }

  private onWheel(e: WheelEvent): void {
    if (!(e.ctrlKey || e.metaKey) || e.deltaY === 0) return;
    e.preventDefault();
    this.step(e.deltaY < 0 ? 1 : -1);
  }

  open(): void {
    const z = this.env.get();
    const item = (zoom: number | null, label: string) =>
      h(
        "button",
        {
          class: `fmt-item${z === zoom ? " on" : ""}`,
          type: "button",
          role: "menuitemradio",
          "aria-checked": String(z === zoom),
          "data-zoom": zoom === null ? "fit" : String(zoom),
          onclick: () => {
            this.close();
            this.set(zoom);
          },
        },
        h("span", { class: "fmt-label" }, label),
      );
    this.pop = h("div", { class: "fmt-pop zoom-pop", role: "menu" }, item(null, `${t("top.zoomFit")} (${pct(this.env.fit())})`), h("div", { class: "ctx-sep" }), ...LEVELS.map((l) => item(l, pct(l))));
    document.body.appendChild(this.pop);
    const r = this.btn.getBoundingClientRect();
    const pr = this.pop.getBoundingClientRect();
    this.pop.style.left = `${Math.max(4, Math.min(r.left + r.width / 2 - pr.width / 2, innerWidth - pr.width - 4))}px`;
    this.pop.style.top = `${Math.max(4, r.top - pr.height - 6)}px`;
    this.btn.classList.add("on");
    addEventListener("pointerdown", this.away, true);
    addEventListener("keydown", this.key, true);
    (this.pop.querySelector<HTMLButtonElement>(".fmt-item.on") ?? this.pop.querySelector<HTMLButtonElement>(".fmt-item"))?.focus({ preventScroll: true });
  }

  close(): void {
    if (!this.pop) return;
    this.pop.remove();
    this.pop = null;
    this.btn.classList.remove("on");
    removeEventListener("pointerdown", this.away, true);
    removeEventListener("keydown", this.key, true);
  }

  private readonly away = (e: Event) => {
    if (!this.pop?.contains(e.target as Node) && !this.btn.contains(e.target as Node)) this.close();
  };
  private readonly key = (e: KeyboardEvent) => {
    if (e.key !== "Escape") return;
    e.preventDefault();
    e.stopPropagation();
    this.close();
    this.btn.focus();
  };
}
