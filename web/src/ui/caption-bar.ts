/**
 * The caption look as a toolbar over the preview (the Text screen): font
 * (the computer's fonts too), size and letter spacing dragged in px, bold /
 * italic / capitals / shadow, color, the ready-made looks, one line / two lines / only the word being said, the animation and
 * its settings, and ☆ my default. With the project's custom animation (✦,
 * made by the assistant) only font, size, color and its declared colors
 * show, plus 💬 to ask the assistant for an adjustment. Built from the shared helpers of
 * caption-style.ts, so it is the same look as the inspector's. Dragging
 * updates the preview live (one undo step on release).
 */
import type { Project, SubtitleStyle } from "../../../src/schema/project.js";
import { frameSize } from "../../../src/schema/project.js";
import { t } from "../../../src/i18n/index.js";
import type { EditorStore } from "../state/store.js";
import { fontInput } from "../system-fonts.js";
import {
  askCaptionAdjustButton,
  askNewCaptionAnimation,
  captionAnimationChoices,
  captionDefaultButtons,
  captionLineControls,
  captionLookChips,
  captionParamControls,
  captionTextToggles,
  customStateMark,
  isCustomCaption,
} from "./caption-style.js";
import { h } from "./dom.js";
import { iconButton } from "./icons.js";
import { scrubInput, type ScrubOptions } from "./inspector.js";

export class CaptionBar {
  private visible = false;
  private drawn = "";

  constructor(
    private readonly root: HTMLElement,
    private readonly store: EditorStore,
    private readonly message: (text: string) => void,
  ) {
    root.classList.add("cap-bar");
    store.on((r) => {
      if (r === "project" || r === "history") this.render();
    });
  }

  show(on: boolean): void {
    this.visible = on;
    this.root.hidden = !on;
    if (on) this.render(true);
  }

  private styled(patch: Partial<SubtitleStyle>, base: Project = this.store.project): Project {
    const next = structuredClone(base);
    for (const [k, v] of Object.entries(patch)) {
      if (v === undefined) delete (next.subtitles.style as Record<string, unknown>)[k];
      else (next.subtitles.style as Record<string, unknown>)[k] = v;
    }
    return next;
  }

  private change = (patch: Partial<SubtitleStyle>): void => {
    this.store.apply(this.styled(patch));
  };

  /** A value dragged in px: the preview follows live, one undo step on release; a click types it. */
  private scrub(value: number, patch: (v: number) => Partial<SubtitleStyle>, o: ScrubOptions & { cls: string }): HTMLElement {
    const el = scrubInput(
      value,
      {
        drag: (v) => this.store.transient(this.styled(patch(v))),
        dragEnd: () => this.store.commit(),
        set: (v) => this.change(patch(v)),
      },
      { suffix: "px", ...o },
    );
    el.classList.add(o.cls);
    return el;
  }

  private render(force = false): void {
    const p = this.store.project;
    if (!this.visible || !p) return;
    const st = p.subtitles.style;
    const sig = JSON.stringify(st);
    if (!force && sig === this.drawn) return;
    // Typing in one of its fields: do not pull it away.
    if (!force && this.root.contains(document.activeElement) && (document.activeElement as HTMLElement).matches("input[type=text], select")) return;
    this.drawn = sig;
    const frame = frameSize(p);
    const font = fontInput(st.fontFamily, (v) => this.change({ fontFamily: v }), { cls: "cs-font" });
    font.dataset.tip = t("captionStyle.font");
    const size = this.scrub(st.fontSize, (v) => ({ fontSize: Math.max(8, Math.round(v)) }), { min: 8, max: 600, tip: t("captionStyle.sizeTip"), cls: "cs-size" });
    const toggles = captionTextToggles(st, this.change);
    const looks = iconButton("spark", t("captionStyle.looksTip"), (e) => this.popover(e.currentTarget as HTMLElement, [captionLookChips(st, frame, this.change)]), { cls: "sm flat", data: { act: "cap-looks" } });
    const color = h("input", { type: "color", value: st.color.toLowerCase(), "data-tip": t("captionStyle.color"), class: "cap-color" });
    color.addEventListener("change", () => this.change({ color: color.value.toUpperCase() }));
    const spacing = this.scrub(st.letterSpacing ?? -0.5, (v) => ({ letterSpacing: Math.round(v * 10) / 10 }), { min: -20, max: 100, step: 0.5, digits: 1, tip: t("captionStyle.letterSpacingTip"), cls: "cs-spacing" });
    // The project's custom animation (✦) and "+ ask the AI" are in the menu too.
    const ASK = "__ask";
    const anim = h(
      "select",
      { class: "cap-anim", "data-tip": captionAnimationChoices(st).find((a) => a.id === st.animation)?.hint ?? t("captionStyle.animation") },
      ...captionAnimationChoices(st).map((a) => h("option", { value: a.id, selected: st.animation === a.id }, a.label)),
      h("option", { value: ASK }, `＋ ${t("captionCustom.askNew")}…`),
    );
    anim.addEventListener("change", () => {
      if (anim.value === ASK) {
        anim.value = st.animation;
        askNewCaptionAnimation();
        return;
      }
      this.change({ animation: anim.value as SubtitleStyle["animation"] });
    });
    const params = captionParamControls(st, this.change);
    const more = params.length ? iconButton("sliders", t("captionBar.animSettings"), (e) => this.popover(e.currentTarget as HTMLElement, params), { cls: "sm flat cap-anim-settings" }) : null;
    if (isCustomCaption(st)) {
      // Made by the assistant: only the basic adjustments; movement and lines are asked for.
      this.root.replaceChildren(font, size, color, anim, customStateMark() ?? "", ...(more ? [more] : []), askCaptionAdjustButton(st), looks, captionDefaultButtons(st, frame, this.change, this.message));
      return;
    }
    this.root.replaceChildren(
      font,
      size,
      toggles,
      color,
      h("span", { class: "cap-av", "data-tip": t("captionStyle.letterSpacingTip") }, "AV", spacing),
      ...(st.animation !== "none" ? captionLineControls(st, this.change) : []),
      anim,
      ...(more ? [more] : []),
      looks,
      captionDefaultButtons(st, frame, this.change, this.message),
    );
  }

  private popover(anchor: HTMLElement, content: HTMLElement[]): void {
    document.querySelector(".cap-pop")?.remove();
    const pop = h("div", { class: "cap-pop cs", role: "dialog" }, ...content);
    document.body.append(pop);
    const r = anchor.getBoundingClientRect();
    Object.assign(pop.style, { left: `${Math.max(8, Math.min(window.innerWidth - 268, r.left - 100))}px`, top: `${r.bottom + 4}px` });
    const off = (e: MouseEvent) => {
      if (pop.contains(e.target as Node) || anchor.contains(e.target as Node)) return;
      pop.remove();
      document.removeEventListener("mousedown", off, true);
    };
    setTimeout(() => document.addEventListener("mousedown", off, true));
  }
}
