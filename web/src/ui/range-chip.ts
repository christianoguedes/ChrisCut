/**
 * The transport's range chip: the marked range's length between brackets; a click plays it.
 * Written only when what it shows changes (never on the engine's `time` event).
 */
import { marksRange, type Marks } from "../../../src/core/marks.js";
import { t } from "../../../src/i18n/index.js";
import { inlineIcon } from "./icons.js";
import { fmtTime } from "./timeline.js";

export class RangeChip {
  private shown = "";

  constructor(
    private readonly el: HTMLButtonElement,
    private readonly env: { marks(): Marks; duration(): number; fps(): number; play(): void },
  ) {
    el.dataset.key = "Ctrl + Shift + Space";
    el.onclick = () => env.play();
  }

  update(m: Marks = this.env.marks()): void {
    const r = marksRange(m, this.env.duration());
    const fps = this.env.fps();
    const key = r ? `${r.start}|${r.end}|${fps}` : "";
    if (key === this.shown) return;
    this.shown = key;
    this.el.hidden = !r;
    // A narrow transport makes room for it (web/src/styles/marks.css).
    this.el.parentElement?.classList.toggle("has-range", !!r);
    if (!r) return;
    this.el.dataset.in = String(r.start);
    this.el.dataset.out = String(r.end);
    this.el.dataset.tip = t("top.rangeTip", { in: fmtTime(r.start, fps), out: fmtTime(r.end, fps) });
    this.el.setAttribute("aria-label", this.el.dataset.tip);
    this.el.replaceChildren(inlineIcon("markIn", 14), fmtTime(r.end - r.start, fps), inlineIcon("markOut", 14));
  }
}
