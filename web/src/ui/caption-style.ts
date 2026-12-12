/**
 * Caption look controls, shared by the transcription screen (animation cards)
 * and the inspector (a menu): the settings of the chosen animation, how much
 * shows at once (one line, two lines, only the word being said), font, size
 * and letter spacing (dragged in px, like a position), color and the person's
 * own default look (save / apply).
 */
import { CAPTION_ANIMATIONS, CAPTION_PARAM_LABEL, type CaptionParam } from "../../../src/core/captions.js";
import type { SubtitleStyle } from "../../../src/schema/project.js";
import { fontInput } from "../system-fonts.js";
import { hasMyCaptionStyle, myCaptionStyle, saveMyCaptionStyle } from "../caption-defaults.js";
import { h } from "./dom.js";
import { iconButton } from "./icons.js";
import { scrubInput } from "./inspector.js";
import { t } from "../../../src/i18n/index.js";

type Change = (patch: Partial<SubtitleStyle>) => void;

/** Every animation of the menu, "none" first. */
export function captionAnimationChoices(): { id: SubtitleStyle["animation"]; label: string; hint: string }[] {
  return [{ id: "none", label: t("captionStyle.noAnimation"), hint: t("captionStyle.noAnimationHint") }, ...CAPTION_ANIMATIONS];
}

/** The settings of the chosen animation (highlight color, box color…). */
export function captionParamControls(st: SubtitleStyle, change: Change): HTMLElement[] {
  const params = CAPTION_ANIMATIONS.find((a) => a.id === st.animation)?.params ?? [];
  const param = (name: CaptionParam): HTMLElement => {
    if (name === "highlightColor" || name === "boxColor") {
      const input = h("input", { type: "color", value: st[name].toLowerCase(), "data-param": name });
      input.addEventListener("change", () => change({ [name]: input.value.toUpperCase() }));
      return h("label", { class: "f" }, h("span", {}, CAPTION_PARAM_LABEL[name]), input);
    }
    const pct = name === "dimOpacity";
    const value = pct ? Math.round(st.dimOpacity * 100) : Math.round(st.emphasisScale * 100);
    const range = h("input", { type: "range", min: pct ? "0" : "100", max: pct ? "100" : "250", step: "5", value: String(value), "data-param": name });
    const out = h("em", {}, `${value}%`);
    range.addEventListener("input", () => (out.textContent = `${range.value}%`));
    range.addEventListener("change", () => change({ [name]: Number(range.value) / 100 }));
    return h("label", { class: "f slider" }, h("span", {}, CAPTION_PARAM_LABEL[name]), range, out);
  };
  return params.map(param);
}

/** A value dragged sideways in px (click to type); `set` once, on release or Enter. `live` while dragging. */
export function pxScrub(value: number, set: (v: number) => void, o: { min?: number; max?: number; step?: number; digits?: number; tip?: string; cls?: string; live?: (v: number) => void } = {}): HTMLElement {
  let last: number | null = null;
  const el = scrubInput(
    value,
    {
      drag: (v) => {
        last = v;
        o.live?.(v);
      },
      dragEnd: () => {
        if (last !== null && last !== value) set(last);
        last = null;
      },
      set,
    },
    { min: o.min, max: o.max, step: o.step ?? 1, digits: o.digits ?? 0, suffix: "px", tip: o.tip },
  );
  if (o.cls) el.classList.add(o.cls);
  return el;
}

/** Words per phrase, dragged sideways (committed on release). */
function wordsScrub(value: number, set: (v: number) => void): HTMLElement {
  let last: number | null = null;
  return scrubInput(
    value,
    {
      drag: (v) => (last = v),
      dragEnd: () => {
        if (last !== null && Math.round(last) !== value) set(last);
        last = null;
      },
      set,
    },
    { min: 1, max: 12, perPx: 0.1, tip: t("captionStyle.wordsPerLine") },
  );
}

/** One line / two lines / only the word being said, plus the words per phrase. */
export function captionLineControls(st: SubtitleStyle, change: Change, scrubWords?: (v: number) => HTMLElement): HTMLElement[] {
  const modes = [
    { id: "one", icon: "lineOne", tip: t("captionStyle.lineOne") },
    { id: "two", icon: "lineTwo", tip: t("captionStyle.lineTwo") },
    { id: "word", icon: "lineWord", tip: t("captionStyle.lineWord") },
  ] as const;
  const seg = h(
    "span",
    { class: "seg cs-lines" },
    ...modes.map((m) => iconButton(m.icon, m.tip, () => change({ lines: m.id }), { cls: `sm${st.lines === m.id ? " on" : ""}`, data: { lines: m.id } })),
  );
  const words =
    st.lines === "word"
      ? null
      : (scrubWords?.(st.wordsPerGroup) ??
        wordsScrub(st.wordsPerGroup, (v) => change({ wordsPerGroup: Math.round(v) })));
  words?.classList.add("cs-words");
  return [h("div", { class: "f" }, h("span", {}, t("captionStyle.lines")), h("span", { class: "cs-row" }, seg, words))];
}

/** ☆ save this look as my default, ↺ apply my default. */
export function captionDefaultButtons(st: SubtitleStyle, frame: { width: number; height: number }, change: Change, done: (msg: string) => void): HTMLElement {
  return h(
    "span",
    { class: "cs-mine" },
    iconButton("star", t("captionStyle.saveDefault"), () => void saveMyCaptionStyle(st, frame.width, frame.height).then(() => done(t("captionStyle.savedDefault"))), { cls: "sm flat cs-save-default" }),
    iconButton("refresh", t("captionStyle.useDefault"), () => change(myCaptionStyle(frame.width, frame.height) as Partial<SubtitleStyle>), { cls: `sm flat cs-use-default${hasMyCaptionStyle() ? " mine" : ""}` }),
  );
}

/** Builds the transcription screen's controls; `change` gets only the fields that changed. */
export function captionStyleControls(st: SubtitleStyle, change: Change, o: { frame: { width: number; height: number }; message: (msg: string) => void }): HTMLElement {
  const cards = h(
    "div",
    { class: "cs-anims" },
    ...captionAnimationChoices().map((a) =>
      h(
        "button",
        {
          class: `cs-anim${st.animation === a.id ? " on" : ""}`,
          "data-anim": a.id,
          "data-tip": a.hint,
          onclick: () => change({ animation: a.id }),
        },
        h("span", { class: `cs-demo d-${a.id}` }, h("i", {}, "Aa"), h("i", {}, "Bb"), h("i", {}, "Cc")),
        h("span", { class: "cs-name" }, a.label),
      ),
    ),
  );
  const params = captionParamControls(st, change);

  const font = fontInput(st.fontFamily, (v) => change({ fontFamily: v }), { cls: "cs-font" });
  const size = pxScrub(st.fontSize, (v) => change({ fontSize: Math.max(8, Math.round(v)) }), { min: 8, max: 600, tip: t("captionStyle.sizeTip"), cls: "cs-size" });
  const spacing = pxScrub(st.letterSpacing ?? -0.5, (v) => change({ letterSpacing: v }), { min: -20, max: 100, step: 0.5, digits: 1, tip: t("captionStyle.letterSpacingTip"), cls: "cs-spacing" });
  const color = h("input", { type: "color", value: st.color.toLowerCase() });
  color.addEventListener("change", () => change({ color: color.value.toUpperCase() }));

  return h(
    "div",
    { class: "cs" },
    h("div", { class: "cs-label" }, t("captionStyle.animation"), captionDefaultButtons(st, o.frame, change, o.message)),
    cards,
    params.length ? h("div", { class: "cs-params" }, ...params) : null,
    ...(st.animation !== "none" ? captionLineControls(st, change) : []),
    h("div", { class: "cs-label" }, t("captionStyle.text")),
    h("label", { class: "f" }, h("span", {}, t("captionStyle.font")), font),
    h("div", { class: "f" }, h("span", {}, t("captionStyle.size")), h("span", { class: "cs-row" }, size, h("span", { class: "cs-av", "data-tip": t("captionStyle.letterSpacingTip") }, "AV"), spacing)),
    h("label", { class: "f" }, h("span", {}, t("captionStyle.color")), color),
  );
}
