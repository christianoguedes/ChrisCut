/**
 * The preview's speed: L / J / K as one ladder (web/src/engine/shuttle.ts), the transport's chip
 * with its menu, and the badge over the picture.
 *
 * Forward the engine plays at the speed, with sound (`PreviewEngine.setRate`); backwards the
 * engine is paused and a loop seeks, silent. The speed lives only while playing: every stop goes
 * back to 1x, and nothing is saved.
 *
 * Drawn when the speed or the play state changes, never on the engine's `time` event.
 */
import "../styles/preview-speed.css";
import { fmtNumber } from "../../../src/i18n/index.js";
import type { PreviewEngine } from "../engine/engine.js";
import { PREVIEW_RATES, shuttleStep } from "../engine/shuttle.js";
import { h } from "./dom.js";
import { inlineIcon } from "./icons.js";
import { openMenu } from "./menu.js";

export interface SpeedEnv {
  engine: PreviewEngine;
  /** The chip (#speed in index.html). */
  chip: HTMLButtonElement;
  /** Where the badge is drawn, over the picture (#viewport). */
  viewport: HTMLElement;
  /** Backwards playback started or stopped (main.ts redraws the Play button). */
  changed(): void;
}

/** How long a change of speed shows large in the middle of the picture. */
const FLASH_MS = 600;

const label = (v: number): string => `${fmtNumber(Math.abs(v) || 1)}×`;

export class PreviewSpeed {
  private readonly engine: PreviewEngine;
  private readonly hud = h("div", { class: "speed-hud", hidden: true });
  private readonly flash = h("div", { class: "speed-flash", hidden: true });
  private flashTimer = 0;
  /** Backwards: −1, −2 or −4 (0: not). */
  private reverse = 0;
  private frame = 0;
  private last = 0;
  /** What is on screen. */
  private drawn = Number.NaN;

  constructor(private readonly env: SpeedEnv) {
    this.engine = env.engine;
    env.viewport.append(this.hud, this.flash);
    env.chip.onclick = () => this.openList();
    this.engine.on("rate", () => this.draw());
    this.engine.on("state", () => this.draw());
    this.draw();
  }

  /** The step being played: 0 paused, 1 to 4 forward, −1 / −2 / −4 backwards. */
  get value(): number {
    return this.reverse || (this.engine.playing ? this.engine.rate : 0);
  }

  /** True while playing backwards (the engine itself is paused then). */
  get reversing(): boolean {
    return this.reverse !== 0;
  }

  /** L (1) and J (−1). */
  step(dir: 1 | -1): void {
    this.go(shuttleStep(this.value, dir));
  }

  /** A speed chosen in the menu: plays at it, from pause too. */
  pick(rate: number): void {
    this.go(rate);
  }

  /** Space, the Play button: what plays stops, else 1x. */
  toggle(): void {
    if (this.value !== 0) this.stop();
    else this.engine.play();
  }

  /** K: stops both ways. */
  stop(): void {
    this.stopReverse();
    this.engine.pause();
  }

  /** Ends the backwards playback, on a frame. */
  stopReverse(): void {
    if (!this.reverse) return;
    this.reverse = 0;
    cancelAnimationFrame(this.frame);
    this.engine.seek(Math.round(this.engine.time * this.engine.fps) / this.engine.fps);
    this.env.changed();
    this.draw();
  }

  private go(v: number): void {
    if (v === this.value) return;
    if (v > 0) {
      this.stopReverse();
      if (!this.engine.playing) this.engine.play();
      this.engine.setRate(v); // does nothing when Play was refused (no timeline)
    } else if (v === 0) this.stop();
    else {
      this.engine.pause();
      this.startReverse(v);
    }
  }

  private startReverse(v: number): void {
    const running = this.reverse !== 0;
    this.reverse = v;
    if (!running) {
      this.last = performance.now();
      this.frame = requestAnimationFrame(this.tick);
      this.env.changed();
    }
    this.draw();
  }

  private readonly tick = (now: number): void => {
    if (!this.reverse) return;
    const t = this.engine.time + ((now - this.last) / 1000) * this.reverse;
    this.last = now;
    this.engine.seek(t);
    if (t <= 0) return this.stopReverse();
    this.frame = requestAnimationFrame(this.tick);
  };

  private draw(): void {
    const v = this.value;
    if (v === this.drawn) return;
    const first = Number.isNaN(this.drawn);
    this.drawn = v;
    const { chip } = this.env;
    const back = v < 0;
    const fast = v !== 0 && v !== 1;
    chip.dataset.rate = String(v);
    chip.classList.toggle("on", fast);
    chip.classList.toggle("rev", back);
    chip.replaceChildren(...(back ? [inlineIcon("play", 10)] : []), label(v));

    const content = () => {
      const dir = inlineIcon("fastForward", 14);
      dir.classList.add("dir");
      return [dir, h("span", {}, label(v)), ...(back ? [inlineIcon("mute", 14)] : [])];
    };
    this.hud.hidden = !fast;
    this.hud.dataset.rate = String(v);
    this.hud.classList.toggle("rev", back);
    if (fast) this.hud.replaceChildren(...content());

    clearTimeout(this.flashTimer);
    this.flash.hidden = v === 0 || first;
    this.flash.classList.toggle("rev", back);
    if (this.flash.hidden) return;
    this.flash.replaceChildren(...content());
    this.flashTimer = window.setTimeout(() => (this.flash.hidden = true), FLASH_MS);
  }

  private openList(): void {
    const at = this.env.chip.getBoundingClientRect();
    const now = this.value;
    openMenu(at.left, at.top, PREVIEW_RATES.map((rate) => ({ label: label(rate), icon: rate === now ? "check" : undefined, run: () => this.pick(rate) })));
    // Above the chip: the transport is at the bottom of the picture.
    const menu = document.querySelector<HTMLElement>(".ctx-menu");
    if (menu) menu.style.top = `${Math.max(4, at.top - menu.offsetHeight - 6)}px`;
  }
}
