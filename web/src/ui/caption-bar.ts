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
import { fontPicker } from "../system-fonts.js";
import {
  askCaptionAdjustButton,
  captionAnimationCards,
  captionAnimationChoices,
  captionDefaultButtons,
  captionLineCards,
  captionLookChips,
  captionParamControls,
  captionTextPanel,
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
      if (r === "project" || r === "history") {
        this.render();
        this.refreshPopover();
      }
    });
  }

  show(on: boolean): void {
    this.visible = on;
    this.root.hidden = !on;
    if (on) this.render(true);
  }

  /**
   * The project with the caption style changed: a new project that shares everything but
   * `subtitles.style` with `base` (never a copy of the project: this runs on every step of a
   * drag, and the views compare what they draw by identity).
   */
  private styled(patch: Partial<SubtitleStyle>, base: Project = this.store.project): Project {
    const style = { ...base.subtitles.style } as Record<string, unknown>;
    for (const [k, v] of Object.entries(patch)) {
      if (v === undefined) delete style[k];
      else style[k] = v;
    }
    return { ...base, subtitles: { ...base.subtitles, style: style as unknown as SubtitleStyle } };
  }

  private change = (patch: Partial<SubtitleStyle>): void => {
    this.store.apply(this.styled(patch));
  };

  /**
   * A value dragged in px: the preview follows live, one undo step on release; a click types it.
   * At most one edit per frame while dragging (the first step at once, then the latest value of
   * each frame), none when the value did not change (words per phrase moves once every 20 px),
   * and the exact last value on release.
   */
  private scrub(value: number, patch: (v: number) => Partial<SubtitleStyle>, o: ScrubOptions & { cls: string }): HTMLElement {
    let waiting: Partial<SubtitleStyle> | null = null;
    let frame = 0;
    let sent = "";
    const send = () => {
      if (!waiting) return;
      const next = waiting;
      waiting = null;
      this.store.transient(this.styled(next));
    };
    const el = scrubInput(
      value,
      {
        drag: (v) => {
          const next = patch(v);
          const sig = JSON.stringify(next);
          if (sig === sent) return;
          sent = sig;
          waiting = next;
          if (frame) return;
          send();
          frame = requestAnimationFrame(() => {
            frame = 0;
            send();
          });
        },
        dragEnd: () => {
          cancelAnimationFrame(frame);
          frame = 0;
          send();
          sent = "";
          this.store.commit();
        },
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
    const pop = (e: Event, ...content: HTMLElement[]) => this.popover(e.currentTarget as HTMLElement, content);
    const livePop = (e: Event, build: () => HTMLElement[]) => this.popover(e.currentTarget as HTMLElement, build(), build);
    const chip = (label: string | HTMLElement, tip: string, act: string, open: (e: Event) => void) =>
      h("button", { type: "button", class: "cap-chip", "data-tip": tip, "data-act": act, onclick: open }, label, h("span", { class: "cap-caret" }, "▾"));
    // A chip that says what it sets: a small title over the current value.
    const named = (title: string, value: string, tip: string, act: string, open: (e: Event) => void) =>
      chip(h("span", { class: "cap-kv" }, h("small", {}, title), h("span", { class: "cap-v" }, value)), tip, act, open);
    // Font ▾: search, recent, this computer's, built in; each written in itself.
    const font = chip(st.fontFamily, t("captionStyle.font"), "cap-font", (e) =>
      pop(
        e,
        fontPicker(st.fontFamily, (f) => (this.close(), this.change({ fontFamily: f })), {
          search: t("captionBar.fontSearch"),
          recent: t("captionBar.fontRecent"),
          system: t("captionBar.fontSystem"),
          bundled: t("captionBar.fontBundled"),
        }),
      ),
    );
    font.firstChild?.replaceWith(h("span", { class: "cap-font-name", style: { fontFamily: `"${st.fontFamily}", sans-serif` } }, st.fontFamily));
    const size = this.scrub(st.fontSize, (v) => ({ fontSize: Math.max(8, Math.round(v)) }), { min: 8, max: 600, tip: t("captionStyle.sizeTip"), cls: "cs-size" });
    const spacing = () => this.spacing();
    // B ▾: the text panel (weight, outline, shadow, spacing, box).
    const text = chip(h("b", {}, "B"), t("captionBar.textTip"), "cap-text", (e) => livePop(e, () => [captionTextPanel(this.store.project.subtitles.style, this.change, this.spacing())]));
    const color = h("input", { type: "color", value: st.color.toLowerCase(), "data-tip": t("captionStyle.color"), class: "cap-color" });
    color.addEventListener("change", () => this.change({ color: color.value.toUpperCase() }));
    const av = h("span", { class: "cap-av", "data-tip": t("captionStyle.letterSpacingTip") }, "AV", spacing());
    // Animation ▾: cards that show each one, then its settings and the words per phrase.
    const current = captionAnimationChoices(st).find((a) => a.id === st.animation);
    const anim = named(t("captionStyle.animation"), current?.label ?? "", current?.hint ?? t("captionStyle.animation"), "cap-anim", (e) => {
      const s = this.store.project.subtitles.style;
      const extra = isCustomCaption(s) ? [] : [...captionParamControls(s, this.change)];
      if (s.lines !== "word" && !isCustomCaption(s)) extra.push(h("div", { class: "f" }, h("span", {}, t("captionStyle.wordsPerLine")), this.scrub(s.wordsPerGroup, (v) => ({ wordsPerGroup: Math.max(1, Math.min(12, Math.round(v))) }), { min: 1, max: 12, step: 1, digits: 0, suffix: "", perPx: 0.05, tip: t("captionStyle.wordsPerLine"), cls: "cs-words" })));
      pop(e, h("div", { class: "cs-ph" }, t("captionStyle.animation")), captionAnimationCards(s, this.change, () => this.close()), ...(extra.length ? [h("div", { class: "cs-anim-extra" }, ...extra)] : []));
    });
    anim.classList.add("cap-anim-chip");
    if (isCustomCaption(st)) anim.classList.add("ai");
    const looks = iconButton("spark", t("captionStyle.looksTip"), (e) => pop(e, captionLookChips(st, frame, this.change)), { cls: "sm flat", data: { act: "cap-looks" } });
    const mine = captionDefaultButtons(st, frame, this.change, this.message);
    if (isCustomCaption(st)) {
      // Made by the assistant: only the basic adjustments; movement and lines are asked for.
      this.root.replaceChildren(font, size, color, ...captionParamControls(st, this.change), anim, customStateMark() ?? "", askCaptionAdjustButton(st), looks, mine);
      return;
    }
    // Lines ▾: cards with a small vertical screen showing one line, two lines or only the spoken word.
    const lineLabel = { one: t("captionBar.oneLine"), two: t("captionBar.twoLines"), word: t("captionBar.word") }[st.lines];
    const lines = named(t("captionBar.lines"), lineLabel, t("captionBar.linesTip"), "cap-lines", (e) =>
      pop(e, h("div", { class: "cs-ph" }, t("captionBar.linesTitle")), captionLineCards(this.store.project.subtitles.style, (patch) => (this.close(), this.change(patch)))),
    );
    lines.classList.add("cs-lines");
    this.root.replaceChildren(font, size, text, color, av, lines, anim, looks, mine);
  }

  /** Letter spacing, dragged in px. */
  private spacing(): HTMLElement {
    const st = this.store.project.subtitles.style;
    return this.scrub(st.letterSpacing ?? -0.5, (v) => ({ letterSpacing: Math.round(v * 10) / 10 }), { min: -20, max: 100, step: 0.5, digits: 1, tip: t("captionStyle.letterSpacingTip"), cls: "cs-spacing" });
  }

  private close(): void {
    document.querySelector(".cap-pop")?.remove();
  }

  /** The open popover's builder: it is drawn again after each change made in it (not while dragging). */
  private popBuild: (() => HTMLElement[]) | null = null;
  private popHeld = false;

  private popover(anchor: HTMLElement, content: HTMLElement[], build?: () => HTMLElement[]): void {
    document.querySelector(".cap-pop")?.remove();
    const wide = content.some((c) => c.matches(".cs-anim-cards, .cs-ph"));
    const pop = h("div", { class: `cap-pop cs${wide ? " wide" : ""}`, role: "dialog" }, ...content);
    this.popBuild = build ?? null;
    pop.addEventListener("pointerdown", () => (this.popHeld = true));
    window.addEventListener("pointerup", () => (this.popHeld = false));
    document.body.append(pop);
    const r = anchor.getBoundingClientRect();
    const w = pop.offsetWidth;
    Object.assign(pop.style, { left: `${Math.max(8, Math.min(window.innerWidth - w - 8, r.left))}px`, top: `${r.bottom + 4}px` });
    const off = (e: MouseEvent) => {
      if (pop.contains(e.target as Node) || anchor.contains(e.target as Node)) return;
      pop.remove();
      this.popBuild = null;
      document.removeEventListener("mousedown", off, true);
    };
    setTimeout(() => document.addEventListener("mousedown", off, true));
  }

  /** After a change: the open popover shows the new values (kept while a value is being dragged). */
  private refreshPopover(): void {
    const pop = document.querySelector<HTMLElement>(".cap-pop");
    if (!pop) return;
    const typing = pop.contains(document.activeElement) && (document.activeElement as HTMLElement).matches("input:not([type=color]):not([type=checkbox]):not([type=range])");
    if (!this.popBuild || this.popHeld || typing) return;
    pop.replaceChildren(...this.popBuild());
  }
}
