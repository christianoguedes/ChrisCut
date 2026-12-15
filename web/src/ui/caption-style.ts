/**
 * Caption look controls, shared by the transcription screen (animation cards)
 * and the inspector (a menu): the ready-made looks (chips drawn in the look
 * itself), the settings of the chosen animation, how much shows at once (one
 * line, two lines, only the word being said), font, size and letter spacing
 * (dragged in px, like a position), bold / italic / capitals / shadow, color,
 * outline, box and the person's own default look (save / apply).
 *
 * A caption animation made by the assistant ("✦ <name> · AI",
 * `subtitles.style.custom`) shows as one more card / menu entry, next to a
 * "+ ask the AI" card. While it is the animation, only the basic adjustments
 * show (font, size, text color and the colors it declares); its movement and
 * lines are changed by asking the assistant (the 💬 icon).
 */
import { CAPTION_ANIMATIONS, CAPTION_PARAM_LABEL, defaultCaptionStyle, MAX_CAPTION_STYLES, WORDS_AUTO, type CaptionParam, type CaptionPreset } from "../../../src/core/captions.js";
import { CAPTION_LOOKS, captionLookStyle, currentCaptionLook, type CaptionLook } from "../../../src/core/caption-looks.js";
import type { SubtitleStyle } from "../../../src/schema/project.js";
import { fontInput, fontPicker } from "../system-fonts.js";
import {
  addCaptionStyle,
  applyCaptionLook,
  applyMyCaptionStyle,
  captionPresetFields,
  defaultCaptionStyleId,
  deleteCaptionStyle,
  hasMyCaptionStyle,
  makeDefaultCaptionStyle,
  matchingCaptionStyle,
  onCaptionDefaults,
  renameCaptionStyle,
  saveMyCaptionStyle,
  savedCaptionStyles,
} from "../caption-defaults.js";
import { openMenu } from "./menu.js";
import "../styles/caption-style.css";
import { customCaptionState } from "../engine/subtitles.js";
import { askAssistant } from "./chat.js";
import { h } from "./dom.js";
import { iconButton, inlineIcon } from "./icons.js";
import { scrubInput, stateBadge } from "./inspector.js";
import { t } from "../../../src/i18n/index.js";

type Change = (patch: Partial<SubtitleStyle>) => void;

/** Every animation of the menu, "none" first; the project's custom one (✦) last. */
export function captionAnimationChoices(st?: SubtitleStyle): { id: SubtitleStyle["animation"]; label: string; hint: string }[] {
  return [
    { id: "none", label: t("captionStyle.noAnimation"), hint: t("captionStyle.noAnimationHint") },
    ...CAPTION_ANIMATIONS,
    ...(st?.custom ? [{ id: "custom" as const, label: t("captionCustom.label", { name: st.custom.name }), hint: t("captionCustom.hint") }] : []),
  ];
}

/** True while the project's custom animation (made by the assistant) is the one in use: only the basic adjustments show. */
export const isCustomCaption = (st: SubtitleStyle): boolean => st.animation === "custom" && !!st.custom;

/** "+ ask the AI" for a new animation: the assistant opens with a prompt to complete. */
export function askNewCaptionAnimation(): void {
  askAssistant(t("captionCustom.askNewPrompt"));
}

/** 💬 ask the assistant to adjust the custom animation (movement, lines…). */
export function askCaptionAdjustButton(st: SubtitleStyle): HTMLElement {
  return iconButton("ask", t("captionCustom.askAdjust"), () => askAssistant(t("captionCustom.askAdjustPrompt", { name: st.custom?.name ?? "" })), { cls: "sm flat cs-ask-adjust" });
}

/** The colors the custom animation declares (e.g. "Glow"), each a color well. */
function customColorControls(st: SubtitleStyle, change: Change): HTMLElement[] {
  const c = st.custom;
  if (!c) return [];
  return Object.entries(c.colors ?? {}).map(([id, v]) => {
    const input = h("input", { type: "color", value: v.value.toLowerCase(), "data-custom-color": id });
    input.addEventListener("change", () => change({ custom: { ...c, colors: { ...c.colors, [id]: { ...v, value: input.value.toUpperCase() } } } }));
    return h("label", { class: "f cs-param" }, h("span", { "data-tip": v.label }, v.label), input);
  });
}

/** The settings of the chosen animation (highlight color, box color…; a custom one's declared colors). */
export function captionParamControls(st: SubtitleStyle, change: Change): HTMLElement[] {
  if (isCustomCaption(st)) return customColorControls(st, change);
  const params = CAPTION_ANIMATIONS.find((a) => a.id === st.animation)?.params ?? [];
  const param = (name: CaptionParam): HTMLElement => {
    if (name === "highlightColor" || name === "boxColor") {
      const input = h("input", { type: "color", value: st[name].toLowerCase(), "data-param": name });
      input.addEventListener("change", () => change({ [name]: input.value.toUpperCase() }));
      return h("label", { class: "f cs-param" }, h("span", { "data-tip": CAPTION_PARAM_LABEL[name] }, CAPTION_PARAM_LABEL[name]), input);
    }
    const pct = name === "dimOpacity";
    const value = pct ? Math.round(st.dimOpacity * 100) : Math.round(st.emphasisScale * 100);
    const range = h("input", { type: "range", min: pct ? "0" : "100", max: pct ? "100" : "250", step: "5", value: String(value), "data-param": name });
    const out = h("em", {}, `${value}%`);
    range.addEventListener("input", () => (out.textContent = `${range.value}%`));
    range.addEventListener("change", () => change({ [name]: Number(range.value) / 100 }));
    return h("label", { class: "f slider cs-param" }, h("span", { "data-tip": CAPTION_PARAM_LABEL[name] }, CAPTION_PARAM_LABEL[name]), range, out);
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
    // A custom animation is saved with its code, so other projects get it too.
    iconButton("star", t("captionStyle.saveDefault"), () => void saveMyCaptionStyle(st, frame.width, frame.height, customCaptionState()?.code).then(() => done(t("captionStyle.savedDefault"))), { cls: "sm flat cs-save-default" }),
    iconButton("refresh", t("captionStyle.useDefault"), () => void applyMyCaptionStyle(frame.width, frame.height, change).catch((e: Error) => done(e.message)), { cls: `sm flat cs-use-default${hasMyCaptionStyle() ? " mine" : ""}` }),
  );
}

/** A sample of a look drawn in the look itself ("Aa Bb": the second word as the animation shows the spoken word). */
function lookSample(l: CaptionLook, fontFamily: string): HTMLElement {
  const p = l.preset.style;
  const outline = (p.outlineWidth ?? 0) > 0;
  const words = p.lines === "word" ? ["Aa"] : ["Aa", "Bb"];
  const spans = words.map((w) => h("i", {}, w));
  const said = spans[spans.length - 1];
  const hl = p.highlightColor ?? "#FC831E";
  if (p.animation === "palavra" || p.animation === "cor") said.style.color = hl;
  else if (p.animation === "foco") Object.assign(said.style, { color: hl, fontSize: "1.2em" });
  else if (p.animation === "karaoke") {
    spans[0].style.color = hl;
    said.style.opacity = String(p.dimOpacity ?? 0.45);
  } else if (p.animation === "caixa") Object.assign(said.style, { background: p.boxColor, borderRadius: "3px", padding: "0 2px" });
  else if (p.animation === "subir") Object.assign(said.style, { opacity: "0.55", transform: "translateY(2px)" });
  const txt = h("span", { class: "cs-look-txt" }, ...spans);
  Object.assign(txt.style, {
    fontFamily: `"${fontFamily}", sans-serif`,
    fontWeight: p.bold === false ? "500" : "800",
    color: p.color ?? "#FFFFFF",
    textTransform: p.uppercase ? "uppercase" : "none",
    // Capitals are wider: a smaller sample keeps both words inside the chip.
    ...(p.uppercase && words.length > 1 ? { fontSize: "10.5px", gap: "2px" } : {}),
    textShadow: p.shadow !== false && !p.backgroundColor ? "0 1px 3px rgba(0,0,0,.6)" : "none",
    ...(outline ? { webkitTextStroke: `${(p.outlineWidth ?? 0) > 5 ? 2.5 : 1.5}px ${p.outlineColor ?? "#000"}`, paintOrder: "stroke fill" } : {}),
    ...(p.backgroundColor ? { background: p.backgroundColor, padding: "1px 4px", borderRadius: "2px" } : {}),
  } as Partial<CSSStyleDeclaration>);
  return txt;
}

/** The ready-made looks as chips (one click applies the look; the font and the placement stay). */
export function captionLookChips(st: SubtitleStyle, frame: { width: number; height: number }, change: Change): HTMLElement {
  const cur = currentCaptionLook(st);
  return h(
    "div",
    { class: "cs-looks", role: "group" },
    ...CAPTION_LOOKS.map((l) =>
      h(
        "button",
        {
          type: "button",
          class: `cs-look${cur === l.id ? " on" : ""}`,
          "data-look": l.id,
          "data-tip": l.label,
          "aria-label": l.label,
          onclick: () => change(captionLookStyle(l.id, frame.width, frame.height) as Partial<SubtitleStyle>),
        },
        lookSample(l, st.fontFamily),
      ),
    ),
  );
}

/** Bold, italic, capitals and shadow as icon toggles. */
export function captionTextToggles(st: SubtitleStyle, change: Change): HTMLElement {
  const box = !!st.backgroundColor;
  const shadowOn = !box && (st.shadow ?? st.animation !== "none");
  const items = [
    { key: "bold", icon: "bold", tip: t("captionStyle.bold"), on: st.bold, fn: () => change({ bold: !st.bold }) },
    { key: "italic", icon: "italic", tip: t("captionStyle.italic"), on: st.italic, fn: () => change({ italic: !st.italic }) },
    { key: "uppercase", icon: "caseUpper", tip: t("captionStyle.uppercase"), on: st.uppercase, fn: () => change({ uppercase: !st.uppercase }) },
    { key: "shadow", icon: "textShadow", tip: t("captionStyle.shadow"), on: shadowOn, fn: () => change({ shadow: !shadowOn }), disabled: box },
  ];
  return h(
    "span",
    { class: "seg cs-toggles" },
    ...items.map((i) => iconButton(i.icon, i.tip, i.fn, { cls: `sm${i.on ? " on" : ""}`, disabled: i.disabled, data: { toggle: i.key } })),
  );
}

/** A color well that commits on change. */
function colorWell(value: string, set: (v: string) => void, tip?: string): HTMLInputElement {
  const input = h("input", { type: "color", value: value.toLowerCase(), ...(tip ? { "data-tip": tip } : {}) });
  input.addEventListener("change", () => set(input.value.toUpperCase()));
  return input;
}

/** Outline thickness, dragged in px. */
export function outlineScrub(st: SubtitleStyle, change: Change): HTMLElement {
  return pxScrub(st.outlineWidth, (v) => change({ outlineWidth: Math.max(0, Math.round(v * 10) / 10) }), { min: 0, max: 40, step: 0.5, digits: 1, tip: t("captionStyle.outlineWidthTip"), cls: "cs-outline-w" });
}

/** Box behind the text: on/off, color and opacity (dragged in %). */
export function captionBoxControls(st: SubtitleStyle, change: Change): HTMLElement {
  const on = !!st.backgroundColor;
  const toggle = h("input", { type: "checkbox", checked: on, class: "cs-box-on", "data-tip": t("captionStyle.boxTip") });
  toggle.addEventListener("change", () => change({ backgroundColor: toggle.checked ? "#000000" : undefined }));
  let last: number | null = null;
  const opacity = on
    ? scrubInput(
        st.backgroundOpacity,
        {
          drag: (v) => (last = v),
          dragEnd: () => {
            if (last !== null && last !== st.backgroundOpacity) change({ backgroundOpacity: Math.min(1, Math.max(0, last)) });
            last = null;
          },
          set: (v) => change({ backgroundOpacity: Math.min(1, Math.max(0, v)) }),
        },
        { min: 0, max: 100, scale: 100, suffix: "%", tip: t("captionStyle.boxOpacityTip") },
      )
    : null;
  opacity?.classList.add("cs-box-op");
  return h("span", { class: "cs-row cs-box" }, toggle, on ? colorWell(st.backgroundColor!, (v) => change({ backgroundColor: v }), t("captionStyle.boxTip")) : null, opacity);
}

/** Builds the transcription screen's controls; `change` gets only the fields that changed. */
export function captionStyleControls(st: SubtitleStyle, change: Change, o: { frame: { width: number; height: number }; message: (msg: string) => void }): HTMLElement {
  const cards = h(
    "div",
    { class: "cs-anims" },
    ...captionAnimationChoices(st).map((a) =>
      h(
        "button",
        {
          class: `cs-anim${st.animation === a.id ? " on" : ""}${a.id === "custom" ? " custom" : ""}`,
          "data-anim": a.id,
          "data-tip": a.hint,
          onclick: () => change({ animation: a.id }),
        },
        h("span", { class: `cs-demo d-${a.id}` }, h("i", {}, "Aa"), h("i", {}, "Bb"), h("i", {}, "Cc")),
        h("span", { class: "cs-name" }, a.label),
      ),
    ),
    h(
      "button",
      { class: "cs-anim cs-ask", "data-anim-ask": "1", "data-tip": t("captionCustom.askNewHint"), onclick: askNewCaptionAnimation },
      h("span", { class: "cs-demo" }, "＋"),
      h("span", { class: "cs-name" }, t("captionCustom.askNew")),
    ),
  );
  const params = captionParamControls(st, change);
  const custom = isCustomCaption(st);

  const font = fontInput(st.fontFamily, (v) => change({ fontFamily: v }), { cls: "cs-font" });
  const size = pxScrub(st.fontSize, (v) => change({ fontSize: Math.max(8, Math.round(v)) }), { min: 8, max: 600, tip: t("captionStyle.sizeTip"), cls: "cs-size" });
  const spacing = pxScrub(st.letterSpacing ?? -0.5, (v) => change({ letterSpacing: v }), { min: -20, max: 100, step: 0.5, digits: 1, tip: t("captionStyle.letterSpacingTip"), cls: "cs-spacing" });
  const color = colorWell(st.color, (v) => change({ color: v }));
  const outline = colorWell(st.outlineColor, (v) => change({ outlineColor: v }));

  if (custom)
    // Made by the assistant: only the basic adjustments; movement and lines are asked for in the chat.
    return h(
      "div",
      { class: "cs cs-is-custom" },
      h("div", { class: "cs-label", "data-tip": t("captionStyle.looksTip") }, t("captionStyle.looks"), captionDefaultButtons(st, o.frame, change, o.message)),
      captionLookChips(st, o.frame, change),
      h("div", { class: "cs-label" }, t("captionStyle.animation"), customStateMark(), askCaptionAdjustButton(st)),
      cards,
      h("label", { class: "f" }, h("span", {}, t("captionStyle.font")), font),
      h("div", { class: "f" }, h("span", {}, t("captionStyle.size")), size),
      h("label", { class: "f" }, h("span", {}, t("captionStyle.color")), color),
      params.length ? h("div", { class: "cs-params" }, ...params) : null,
    );
  return h(
    "div",
    { class: "cs" },
    h("div", { class: "cs-label", "data-tip": t("captionStyle.looksTip") }, t("captionStyle.looks"), captionDefaultButtons(st, o.frame, change, o.message)),
    captionLookChips(st, o.frame, change),
    h("div", { class: "cs-label" }, t("captionStyle.animation")),
    cards,
    params.length ? h("div", { class: "cs-params" }, ...params) : null,
    ...(st.animation !== "none" ? captionLineControls(st, change) : []),
    h("div", { class: "cs-label" }, t("captionStyle.text")),
    h("label", { class: "f" }, h("span", {}, t("captionStyle.font")), font),
    h("div", { class: "f" }, h("span", {}, t("captionStyle.size")), h("span", { class: "cs-row" }, size, h("span", { class: "cs-av", "data-tip": t("captionStyle.letterSpacingTip") }, "AV"), spacing)),
    h("div", { class: "f" }, h("span", {}, t("captionStyle.textStyle")), captionTextToggles(st, change)),
    h("label", { class: "f" }, h("span", {}, t("captionStyle.color")), color),
    h("div", { class: "f" }, h("span", {}, t("captionStyle.outline")), h("span", { class: "cs-row" }, outline, outlineScrub(st, change))),
    h("div", { class: "f" }, h("span", { "data-tip": t("captionStyle.boxTip") }, t("captionStyle.box")), captionBoxControls(st, change)),
  );
}

/** A warning mark when the custom animation's code cannot be used (the captions show still); the reason in its tooltip. */
export function customStateMark(): HTMLElement | null {
  const err = customCaptionState()?.error;
  if (!err) return null;
  return stateBadge("cs-custom-error", "error", t("captionCustom.brokenTip", { error: err }));
}

/** "a gente edita" written as an animation shows it, with the spoken word in the middle. */
function animationSample(id: SubtitleStyle["animation"], st: SubtitleStyle): HTMLElement {
  const words = st.lines === "word" ? [t("captionBar.sampleWord")] : t("captionBar.sample").split(" ");
  const spans = words.map((w, i) => h("i", { style: `--i:${i}` }, w));
  const said = spans[Math.min(1, spans.length - 1)];
  const hl = st.highlightColor ?? "#FC831E";
  if (id === "palavra" || id === "cor") said.style.color = hl;
  else if (id === "foco") Object.assign(said.style, { color: hl, fontSize: "1.25em" });
  else if (id === "karaoke") {
    spans[0].style.color = hl;
    said.style.color = hl;
    for (const s of spans.slice(2)) s.style.opacity = String(st.dimOpacity ?? 0.45);
  } else if (id === "negrito") {
    for (const s of spans) s.style.fontWeight = "400";
    Object.assign(said.style, { fontWeight: "800", color: hl });
  } else if (id === "caixa") Object.assign(said.style, { background: st.boxColor ?? "#3B82F6", borderRadius: "3px", padding: "0 3px" });
  else if (id === "subir") {
    for (const s of spans.slice(2)) s.style.opacity = "0";
    said.style.display = "inline-block";
    said.style.transform = "translateY(2px)";
  } else if (id === "maquina") {
    for (const s of spans.slice(2)) s.style.opacity = "0";
    said.textContent = `${said.textContent!.slice(0, 2)}▌`;
  } else if (id === "custom") {
    const c = Object.values(st.custom?.colors ?? {})[0]?.value ?? "#B47CFF";
    Object.assign(said.style, { color: c, textShadow: `0 0 8px ${c}` });
  }
  const box = h("span", { class: "cs-anim-txt" }, ...spans);
  Object.assign(box.style, { fontFamily: `"${st.fontFamily}", sans-serif`, fontWeight: st.bold ? "800" : "500", color: st.color, textTransform: st.uppercase ? "uppercase" : "none" });
  // What the hover animation of the panel's cards (caption-style.css) moves between.
  box.style.setProperty("--base", st.color);
  box.style.setProperty("--hl", hl);
  box.style.setProperty("--bx", st.boxColor ?? "#3B82F6");
  box.style.setProperty("--dim", String(st.dimOpacity ?? 0.45));
  box.dataset.play = id;
  return box;
}

/**
 * The animations as cards, each showing how it moves the spoken word; the
 * project's ✦ animation made by the AI, and "+ ask the AI" for a new one.
 */
export function captionAnimationCards(st: SubtitleStyle, change: Change, o: { hover?: (id: SubtitleStyle["animation"] | null) => void } = {}): HTMLElement {
  const card = (a: { id: SubtitleStyle["animation"]; label: string; hint: string }) =>
    h(
      "button",
      {
        type: "button",
        class: `cs-anim-card${st.animation === a.id ? " on" : ""}${a.id === "custom" ? " ai" : ""}`,
        "data-anim": a.id,
        "data-tip": a.hint,
        "aria-pressed": st.animation === a.id ? "true" : "false",
        // Hovering plays the animation (in the card, and on the preview through `o.hover`); nothing changes in the project.
        onmouseenter: o.hover ? () => o.hover?.(a.id) : undefined,
        onmouseleave: o.hover ? () => o.hover?.(null) : undefined,
        onclick: () => {
          if (st.animation !== a.id) change({ animation: a.id });
        },
      },
      h("span", { class: "cs-anim-name" }, a.label),
      animationSample(a.id, st),
    );
  const ask = h(
    "button",
    {
      type: "button",
      class: "cs-anim-card ask",
      "data-anim": "ask",
      "data-tip": t("captionCustom.askNew"),
      onclick: () => askNewCaptionAnimation(),
    },
    inlineIcon("plus", 16),
    h("span", { class: "cs-anim-name" }, t("captionCustom.askNew")),
  );
  return h("div", { class: "cs-anim-cards", role: "listbox" }, ...captionAnimationChoices(st).map(card), ask);
}

/** One line / two lines / only the spoken word, as cards with a small vertical screen showing each. */
export function captionLineCards(st: SubtitleStyle, change: Change): HTMLElement {
  const words = t("captionBar.sample").split(" ");
  const modes = [
    { id: "one", label: t("captionBar.oneLine"), tip: t("captionStyle.lineOne"), lines: [words.join(" ")] },
    { id: "two", label: t("captionBar.twoLines"), tip: t("captionStyle.lineTwo"), lines: [words.slice(0, 2).join(" "), words.slice(2).join(" ") || words.join(" ")] },
    { id: "word", label: t("captionStyle.wordByWord"), tip: t("captionStyle.lineWord"), lines: [words[Math.min(1, words.length - 1)]] },
  ] as const;
  return h(
    "div",
    { class: "cs-line-cards", role: "listbox" },
    ...modes.map((m) =>
      h(
        "button",
        { type: "button", class: `cs-line-card${st.lines === m.id ? " on" : ""}`, "data-lines": m.id, "data-tip": m.tip, "aria-pressed": st.lines === m.id ? "true" : "false", onclick: () => change({ lines: m.id }) },
        h("span", { class: `cs-phone${m.id === "word" ? " big" : ""}` }, ...m.lines.map((l) => h("span", {}, l))),
        h("span", { class: "cs-anim-name" }, m.label, st.lines === m.id ? inlineIcon("check", 14) : null),
      ),
    ),
  );
}

/** The weight: Regular or Extra bold (`bold`), a segmented control. */
function captionWeightControl(st: SubtitleStyle, change: Change): HTMLElement {
  const btn = (bold: boolean) =>
    h(
      "button",
      {
        type: "button",
        class: `sm${st.bold === bold ? " on" : ""}`,
        "data-weight": bold ? "bold" : "regular",
        "aria-pressed": st.bold === bold ? "true" : "false",
        style: bold ? { fontWeight: "800" } : undefined,
        onclick: () => st.bold === bold || change({ bold }),
      },
      bold ? t("captionBar.extraBold") : t("captionBar.regular"),
    );
  return h("span", { class: "seg cs-weight", role: "group", "data-act": "cap-weight", "aria-label": t("captionStyle.weight") }, btn(false), btn(true));
}

// ---------------------------------------------------------------------------
// The caption style panel of the Text workspace (docs/TEXT-JOURNEY.md S3):
// MY STYLES, LINES, ANIMATION, TEXT. Mounted by the Captions step (S3) and by
// the editor's "Style and animation" (E2).

/** What the panel needs from the screen that mounts it. */
export interface CaptionPanelOptions {
  /** The project's frame (sizes of saved looks are relative to it). */
  frame: { width: number; height: number };
  /** Errors and short confirmations. */
  message: (msg: string) => void;
  /** Hovering an animation card: play it on the preview (`null` when the pointer leaves). Never changes the project. */
  previewAnimation?: (id: SubtitleStyle["animation"] | null) => void;
  /** Hovering a font of the font menu: show it on the preview (`null` when the pointer leaves). */
  previewFont?: (family: string | null) => void;
  /** Live feedback while a value is dragged (e.g. `store.transient`); the value is committed with `change` on release. */
  live?: (patch: Partial<SubtitleStyle>) => void;
  /** The caption's own text, written in each font of the font menu. */
  sample?: () => string;
  /** The style now (the panel redraws itself after the saved styles change). Default: the `st` it was built with. */
  style?: () => SubtitleStyle;
}

/** What the panel keeps while it is drawn again (a name being typed, the last outline and box). */
const panelState: { naming: boolean; renaming: string | null; outlineWidth?: number; backgroundColor?: string } = { naming: false, renaming: null };

const COLOR_NAMES = ["white", "black", "gray", "red", "orange", "yellow", "green", "cyan", "blue", "purple", "pink", "brown"] as const;

/** A short name for a color ("white", "yellow"…), in the interface's language. */
export function colorName(hex: string): string {
  const n = parseInt(hex.replace("#", "").slice(0, 6), 16);
  if (!Number.isFinite(n)) return hex;
  const r = ((n >> 16) & 255) / 255;
  const g = ((n >> 8) & 255) / 255;
  const b = (n & 255) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  const sat = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  let hue = 0;
  if (d) hue = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  hue = (hue * 60 + 360) % 360;
  let name: (typeof COLOR_NAMES)[number];
  if (l > 0.92) name = "white";
  else if (l < 0.16) name = "black";
  else if (sat < 0.15) name = "gray";
  else if ((hue < 15 || hue >= 345) && l >= 0.3) name = "red";
  else if (hue < 45) name = l < 0.35 ? "brown" : "orange";
  else if (hue < 70) name = "yellow";
  else if (hue < 165) name = "green";
  else if (hue < 200) name = "cyan";
  else if (hue < 255) name = "blue";
  else if (hue < 290) name = "purple";
  else if (hue < 345) name = "pink";
  else name = "brown";
  return t(`captionStyle.c_${name}`);
}

/** A swatch with the color's name that opens the color picker (commits on change). */
function swatchField(value: string, set: (v: string) => void, tip: string, act?: string): HTMLElement {
  const input = h("input", { type: "color", value: value.toLowerCase(), class: "csp-color-in", "aria-label": tip });
  const sw = h("span", { class: "csp-sw", style: { background: value } });
  const name = h("span", { class: "csp-cname" }, colorName(value));
  input.addEventListener("input", () => {
    sw.style.background = input.value;
    name.textContent = colorName(input.value);
  });
  input.addEventListener("change", () => set(input.value.toUpperCase()));
  return h("label", { class: "csp-box csp-swatch", "data-tip": tip, ...(act ? { "data-act": act } : {}) }, input, sw, name);
}

/** An on/off switch with its name; `options` show on the same row while it is on. */
function switchRow(act: string, label: string, on: boolean, toggle: () => void, options: (HTMLElement | null)[] = [], o: { disabled?: boolean; tip?: string } = {}): HTMLElement {
  const sw = h(
    "button",
    {
      type: "button",
      role: "switch",
      class: `csp-switch${on ? " on" : ""}`,
      "aria-checked": on ? "true" : "false",
      "aria-label": label,
      "data-act": act,
      disabled: !!o.disabled,
      ...(o.tip ? { "data-tip": o.tip } : {}),
      onclick: toggle,
    },
    h("span", { class: "csp-knob" }),
  );
  const name = h("span", { class: "csp-swname" }, label);
  // The name switches too (a bigger target than the knob).
  name.onclick = () => !o.disabled && toggle();
  return h("div", { class: `csp-swrow${on ? " on" : ""}${o.disabled ? " disabled" : ""}`, "data-switch": act }, sw, name, ...(on && options.length ? [h("span", { class: "csp-swopts" }, ...options)] : []));
}

/** The muted line of a style card: its lines and its animation ("2 lines · Highlight"). */
function styleMeta(st: Partial<SubtitleStyle>, custom?: CaptionPreset["custom"]): string {
  const lines = st.lines === "two" ? t("captionBar.twoLines") : st.lines === "word" ? t("captionStyle.wordByWord") : t("captionBar.oneLine");
  const anim =
    st.animation === "custom" && custom
      ? t("captionCustom.label", { name: custom.name })
      : st.animation === "none"
        ? t("captionStyle.noAnimation")
        : (CAPTION_ANIMATIONS.find((a) => a.id === st.animation)?.label ?? "");
  return `${lines} · ${anim}`;
}

/** The mini caption of a style card: the sample written in the look, on a dark tile. */
function styleTile(st: SubtitleStyle): HTMLElement {
  const txt = animationSample(st.animation, st);
  const box = !!st.backgroundColor;
  Object.assign(txt.style, {
    ...(st.outlineWidth > 0 && !box ? { webkitTextStroke: `${st.outlineWidth > 5 ? 2 : 1}px ${st.outlineColor}`, paintOrder: "stroke fill" } : {}),
    textShadow: !box && (st.shadow ?? st.animation !== "none") ? `0 1px 3px ${st.shadowColor ?? "#000000"}` : "none",
    ...(box ? { background: st.backgroundColor, padding: "1px 5px", borderRadius: "3px" } : {}),
  } as Partial<CSSStyleDeclaration>);
  if (box) txt.style.backgroundColor = `color-mix(in srgb, ${st.backgroundColor} ${Math.round(st.backgroundOpacity * 100)}%, transparent)`;
  return h("span", { class: "csp-tile" }, txt);
}

/**
 * The caption style panel (S3.1 to S3.4): saved styles (with a Custom card
 * when the look in use matches none), lines and words per line, animation
 * cards (hovering plays one), and the text: font menu, size, spacing, colors
 * and four switches. `change` gets only the fields that change (one undo step each).
 */
export function captionStylePanel(st: SubtitleStyle, change: Change, o: CaptionPanelOptions): HTMLElement {
  const root = h("div", { class: "csp", "data-panel": "caption-style" });
  const draw = () => {
    const cur = o.style?.() ?? st;
    root.replaceChildren(stylesSection(cur, change, o, draw), linesSection(cur, change), animationSection(cur, change, o), textSection(cur, change, o));
  };
  draw();
  // Saved styles changed (saved, renamed, deleted, default): drawn again while on screen.
  let seen = false;
  const off = onCaptionDefaults(() => {
    if (root.isConnected) {
      seen = true;
      draw();
    } else if (seen) off();
  });
  return root;
}

function head(title: string, ...right: (HTMLElement | null)[]): HTMLElement {
  return h("div", { class: "csp-head" }, h("h2", { class: "csp-h" }, title), ...(right.length ? [h("div", { class: "csp-acts" }, ...right)] : []));
}

/** An outline button with an icon and a word. */
function actButton(icon: string, label: string, act: string, onclick: (e: MouseEvent) => void, o: { tip?: string; disabled?: boolean } = {}): HTMLButtonElement {
  return h("button", { type: "button", class: "csp-btn", "data-act": act, "data-tip": o.tip, disabled: !!o.disabled, onclick }, inlineIcon(icon, 15), h("span", {}, label));
}

/** S3.1 MY STYLES. */
function stylesSection(st: SubtitleStyle, change: Change, o: CaptionPanelOptions, redraw: () => void): HTMLElement {
  const { width, height } = o.frame;
  const styles = savedCaptionStyles();
  const applied = matchingCaptionStyle(st, width, height);
  const def = defaultCaptionStyleId();
  const fail = (e: unknown) => o.message((e as Error).message);
  const nameField = (value: string, done: (name: string | null) => void) => {
    const input = h("input", { type: "text", class: "csp-name-in", value, placeholder: t("captionStyle.styleName"), "aria-label": t("captionStyle.styleName"), maxlength: 60 });
    let over = false;
    const finish = (name: string | null) => {
      if (over) return;
      over = true;
      done(name);
    };
    input.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Enter") finish(input.value.trim() || null);
      else if (e.key === "Escape") finish(null);
    });
    input.addEventListener("blur", () => finish(input.value.trim() || null));
    setTimeout(() => (input.focus(), input.select()));
    return input;
  };

  const card = (id: string, name: string, look: SubtitleStyle, meta: string, on: boolean, isDefault: boolean, onclick?: () => void) => {
    const renaming = panelState.renaming === id;
    return h(
      renaming ? "div" : "button",
      {
        ...(renaming ? {} : { type: "button" }),
        class: `csp-style${on ? " on" : ""}${id === "custom" ? " custom" : ""}`,
        "data-act": "cap-preset",
        "data-id": id,
        "aria-pressed": on ? "true" : "false",
        "data-tip": id === "custom" ? t("captionStyle.customTip") : name,
        onclick: renaming ? undefined : onclick,
      },
      styleTile(look),
      h(
        "span",
        { class: "csp-sname" },
        renaming
          ? nameField(name, (v) => {
              panelState.renaming = null;
              if (v && v !== name) void renameCaptionStyle(id, v).catch(fail);
              else redraw();
            })
          : h("span", { class: "csp-sname-t" }, name),
        isDefault ? h("span", { class: "csp-badge" }, inlineIcon("star", 11), t("captionStyle.defaultBadge")) : null,
      ),
      h("span", { class: "csp-meta" }, meta),
    );
  };
  const lookOf = (p: CaptionPreset): SubtitleStyle => ({ ...st, ...(captionPresetFields(p, width, height) as Partial<SubtitleStyle>), custom: p.custom ? { name: p.custom.name, path: "", colors: p.custom.colors } : st.custom }) as SubtitleStyle;

  const cards: HTMLElement[] = [];
  // The look in use matches no saved style: it is "Custom", first and applied (D2).
  if (!applied) cards.push(card("custom", t("captionStyle.custom"), st, styleMeta(st, st.custom ? { name: st.custom.name, code: "" } : undefined), true, false));
  for (const s of styles) {
    cards.push(
      card(s.id, s.name, lookOf(s.style), styleMeta(captionPresetFields(s.style, width, height) as Partial<SubtitleStyle>, s.style.custom), s.id === applied, s.id === def, () => {
        if (s.id === applied) return;
        void applyCaptionLook(s.style, width, height, change).catch(fail);
      }),
    );
  }
  if (panelState.naming)
    cards.push(
      h(
        "div",
        { class: "csp-style naming" },
        styleTile(st),
        h(
          "span",
          { class: "csp-sname" },
          nameField("", (v) => {
            panelState.naming = false;
            if (v) void addCaptionStyle(v, st, width, height).catch(fail);
            else redraw();
          }),
        ),
        h("span", { class: "csp-meta" }, styleMeta(st, st.custom ? { name: st.custom.name, code: "" } : undefined)),
      ),
    );

  const full = styles.length >= MAX_CAPTION_STYLES;
  const save = actButton("plus", t("captionStyle.save"), "cap-save", () => ((panelState.naming = true), redraw()), {
    tip: full ? t("captionStyle.tooMany", { n: MAX_CAPTION_STYLES }) : t("captionStyle.saveTip"),
    disabled: full || panelState.naming,
  });
  const makeDef = actButton("star", t("captionStyle.makeDefault"), "cap-default", () => applied && void makeDefaultCaptionStyle(applied).catch(fail), {
    tip: applied ? t("captionStyle.makeDefaultTip") : t("captionStyle.saveFirstTip"),
    disabled: !applied || applied === def,
  });
  const manage = actButton(
    "pencil",
    t("captionStyle.manage"),
    "cap-manage",
    (e) => {
      if (!applied) return;
      const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
      const s = styles.find((x) => x.id === applied)!;
      openMenu(r.left, r.bottom + 4, [
        { label: t("captionStyle.rename"), icon: "pencil", run: () => ((panelState.renaming = applied), redraw()) },
        {
          label: styles.length > 1 ? t("captionStyle.delete") : t("captionStyle.lastStyleTip"),
          icon: "trash",
          danger: true,
          disabled: styles.length <= 1,
          run: () => {
            if (confirm(t("captionStyle.deleteConfirm", { name: s.name }))) void deleteCaptionStyle(applied).catch(fail);
          },
        },
      ]);
    },
    { tip: applied ? t("captionStyle.manage") : t("captionStyle.saveFirstTip"), disabled: !applied },
  );
  return h("section", { class: "csp-sec", "data-sec": "styles" }, head(t("captionStyle.myStyles"), save, makeDef, manage), h("div", { class: "csp-styles" }, ...cards));
}

/** S3.2 LINES: the three cards and "Words per line" (Automatic = `WORDS_AUTO`). */
function linesSection(st: SubtitleStyle, change: Change): HTMLElement {
  const values = ["auto", 2, 3, 4, 5] as const;
  const words =
    st.lines === "word"
      ? null
      : h(
          "span",
          { class: "csp-words" },
          h("span", {}, t("captionStyle.wordsPerLineHead")),
          h(
            "span",
            { class: "csp-seg", role: "group", "data-act": "cap-words", "aria-label": t("captionStyle.wordsPerLineHead") },
            ...values.map((v) => {
              const n = v === "auto" ? WORDS_AUTO : v;
              const on = st.wordsPerGroup === n;
              return h(
                "button",
                {
                  type: "button",
                  class: on ? "on" : "",
                  "data-words": String(v),
                  "aria-pressed": on ? "true" : "false",
                  "data-tip": v === "auto" ? t("captionStyle.wordsAutoTip") : t("captionStyle.wordsMaxTip", { n: v }),
                  onclick: () => on || change({ wordsPerGroup: n }),
                },
                v === "auto" ? t("captionStyle.wordsAuto") : String(v),
              );
            }),
          ),
        );
  return h("section", { class: "csp-sec", "data-sec": "lines" }, head(t("captionStyle.linesHead"), words), captionLineCards(st, change));
}

/** S3.3 ANIMATION: one card per animation (hover plays it), the project's AI one, and "Ask the AI". */
function animationSection(st: SubtitleStyle, change: Change, o: CaptionPanelOptions): HTMLElement {
  const custom = isCustomCaption(st);
  const extra = custom ? customColorControls(st, change) : [];
  return h(
    "section",
    { class: "csp-sec", "data-sec": "animation" },
    head(t("captionStyle.animation"), ...(custom ? [customStateMark(), askCaptionAdjustButton(st)] : [])),
    captionAnimationCards(st, change, { hover: o.previewAnimation }),
    extra.length ? h("div", { class: "cs-params csp-params" }, ...extra) : null,
  );
}

/** S3.4 TEXT: the font menu, size, weight and alignment; height, spacing and colours; then the four switches. */
function textSection(st: SubtitleStyle, change: Change, o: CaptionPanelOptions): HTMLElement {
  const { width, height } = o.frame;
  const field = (label: string, el: HTMLElement, cls = "") => h("div", { class: `csp-field${cls ? ` ${cls}` : ""}` }, h("span", { class: "csp-flabel" }, label), el);
  const scrub = (value: number, patch: (v: number) => Partial<SubtitleStyle>, opts: { min: number; max: number; step?: number; digits?: number; tip: string; cls: string }) =>
    pxScrub(value, (v) => change(patch(v)), { ...opts, live: o.live ? (v) => o.live?.(patch(v)) : undefined });

  // Font: a select-like field written in its own font; the app's font menu under it.
  const fontBtn = h(
    "button",
    { type: "button", class: "csp-box csp-font", "data-act": "cap-font", "aria-haspopup": "listbox", "aria-expanded": "false", "data-tip": t("captionStyle.font") },
    h("span", { class: "csp-font-name", style: { fontFamily: `"${st.fontFamily}", sans-serif` } }, st.fontFamily),
    inlineIcon("chevronDown", 14),
  );
  // The menu opens right under the font field (over the rows under it).
  const fontAt = h("div", { class: "csp-fontat" }, field(t("captionStyle.font"), fontBtn));
  const sizeField = field(t("captionStyle.size"), scrub(st.fontSize, (v) => ({ fontSize: Math.max(8, Math.round(v)) }), { min: 8, max: 600, tip: t("captionStyle.sizeTip"), cls: "cs-size" }), "csp-size");
  const fontCol = h("div", { class: "csp-tx-row csp-tx-font" }, fontAt, sizeField, field(t("captionStyle.weight"), captionWeightControl(st, change), "csp-weight"));
  let menu: HTMLElement | null = null;
  const closeFont = () => {
    menu?.remove();
    menu = null;
    fontBtn.setAttribute("aria-expanded", "false");
    fontBtn.classList.remove("open");
    document.removeEventListener("mousedown", away, true);
    document.removeEventListener("keydown", esc, true);
  };
  const away = (e: MouseEvent) => {
    if (!fontCol.contains(e.target as Node)) closeFont();
  };
  const esc = (e: KeyboardEvent) => {
    if (e.key !== "Escape") return;
    e.preventDefault();
    e.stopPropagation();
    o.previewFont?.(null);
    closeFont();
  };
  fontBtn.addEventListener("click", () => {
    if (menu) return closeFont();
    menu = h(
      "div",
      { class: "csp-fontpop" },
      fontPicker(
        st.fontFamily,
        (f) => {
          closeFont();
          o.previewFont?.(null);
          if (f !== st.fontFamily) change({ fontFamily: f });
        },
        { search: t("captionBar.fontSearch"), recent: t("captionBar.fontRecent"), system: t("captionBar.fontSystem"), bundled: t("captionBar.fontBundled") },
        { sample: o.sample?.() || t("captionBar.sample"), preview: o.previewFont },
      ),
    );
    fontAt.append(menu);
    fontBtn.setAttribute("aria-expanded", "true");
    fontBtn.classList.add("open");
    document.addEventListener("mousedown", away, true);
    document.addEventListener("keydown", esc, true);
  });

  // Alignment and height: the caption box stays where it is (changing the alignment moves the
  // anchor `x` to the box's left, centre or right); the height is the baseline `y` as a % of the
  // frame from the bottom, so ↑ and the up arrow raise the captions.
  const maxW = st.maxWidth ?? width * 0.85;
  const cx = st.x ?? width / 2;
  const boxLeft = st.align === "left" ? cx : st.align === "right" ? cx - maxW : cx - maxW / 2;
  const aligns: [SubtitleStyle["align"], string, string][] = [
    ["left", "alignLeft", t("captionStyle.alignLeft")],
    ["center", "alignCenter", t("captionStyle.alignCenter")],
    ["right", "alignRight", t("captionStyle.alignRight")],
  ];
  const alignSeg = h(
    "div",
    { class: "csp-align", role: "radiogroup", "aria-label": t("captionStyle.align") },
    ...aligns.map(([a, icon, tip]) => {
      const on = st.align === a;
      const b = h("button", { type: "button", role: "radio", class: `csp-align-btn${on ? " on" : ""}`, "data-act": "cap-align", "data-align": a, "aria-checked": String(on), "aria-label": tip, "data-tip": tip }, inlineIcon(icon, 16));
      b.onclick = () => {
        if (on) return;
        const x = Math.round(a === "left" ? boxLeft : a === "right" ? boxLeft + maxW : boxLeft + maxW / 2);
        change({ align: a, x });
      };
      return b;
    }),
  );
  const yNow = st.y ?? height * 0.8;
  const pctOf = (y: number) => Math.round(((height - y) / height) * 1000) / 10;
  const yOf = (pct: number) => Math.round(height - (Math.min(100, Math.max(0, pct)) / 100) * height);
  let heightLast: number | null = null;
  const heightIn = scrubInput(
    pctOf(yNow),
    {
      drag: (v) => {
        heightLast = v;
        o.live?.({ y: yOf(v) });
      },
      dragEnd: () => {
        if (heightLast !== null && yOf(heightLast) !== yNow) change({ y: yOf(heightLast) });
        heightLast = null;
      },
      set: (v) => change({ y: yOf(v) }),
    },
    { min: 0, max: 100, step: 1, digits: 1, suffix: "%", tip: t("captionStyle.positionTip") },
  );
  heightIn.classList.add("cs-height");
  const nudge = (dir: 1 | -1) => {
    const b = iconButton(dir > 0 ? "up" : "down", dir > 0 ? t("captionStyle.moveUp") : t("captionStyle.moveDown"), () => change({ y: yOf(pctOf(yNow) + dir) }), { cls: "csp-nudge", data: { act: dir > 0 ? "cap-up" : "cap-down" } });
    b.addEventListener("mousedown", (e) => e.preventDefault());
    return b;
  };
  const hlKey = st.animation === "caixa" ? "boxColor" : "highlightColor";
  const fields = h(
    "div",
    { class: "csp-tx-row csp-fields" },
    field(t("captionStyle.position"), h("span", { class: "csp-height" }, heightIn, h("span", { class: "csp-nudges" }, nudge(1), nudge(-1)))),
    field(t("captionStyle.spacing"), scrub(st.letterSpacing ?? -0.5, (v) => ({ letterSpacing: Math.round(v * 10) / 10 }), { min: -20, max: 100, step: 0.5, digits: 1, tip: t("captionStyle.letterSpacingTip"), cls: "cs-spacing" })),
    field(t("captionStyle.colorShort"), swatchField(st.color, (v) => change({ color: v }), t("captionStyle.color"), "cap-color"), "wide"),
    field(t("captionStyle.highlight"), swatchField(st[hlKey], (v) => change({ [hlKey]: v }), t("captionStyle.highlightTip"), "cap-highlight"), "wide"),
  );

  // The alignment sits on the font row, after the weight.
  fontCol.append(field(t("captionStyle.align"), alignSeg, "csp-alignf"));

  // Outline: on = a width; off stores 0 and remembers the width to restore it.
  const outlineOn = st.outlineWidth > 0;
  const outline = switchRow(
    "cap-outline",
    t("captionStyle.outline"),
    outlineOn,
    () => {
      if (outlineOn) {
        panelState.outlineWidth = st.outlineWidth;
        change({ outlineWidth: 0 });
      } else change({ outlineWidth: panelState.outlineWidth ?? (defaultCaptionStyle(width, height).outlineWidth as number) });
    },
    [
      swatchField(st.outlineColor, (v) => change({ outlineColor: v }), t("captionStyle.outlineColorTip")),
      scrub(st.outlineWidth, (v) => ({ outlineWidth: Math.max(0.5, Math.round(v * 10) / 10) }), { min: 0.5, max: 40, step: 0.5, digits: 1, tip: t("captionStyle.outlineWidthTip"), cls: "cs-outline-w" }),
    ],
  );
  // Shadow: on/off and its color (a box draws no shadow).
  const box = !!st.backgroundColor;
  const shadowOn = !box && (st.shadow ?? st.animation !== "none");
  const shadow = switchRow("cap-shadow", t("captionStyle.shadowSwitch"), shadowOn, () => change({ shadow: !shadowOn }), [swatchField(st.shadowColor ?? "#000000", (v) => change({ shadowColor: v }), t("captionStyle.shadowColorTip"))], {
    disabled: box,
    tip: box ? t("captionStyle.shadowBoxTip") : t("captionStyle.shadow"),
  });
  // Background box: on = a color; off removes it and remembers the color.
  const opacity = h("input", { type: "range", min: "0", max: "100", step: "5", value: String(Math.round(st.backgroundOpacity * 100)), class: "csp-range", "aria-label": t("captionStyle.opacity") });
  const pct = h("span", { class: "csp-pct" }, `${Math.round(st.backgroundOpacity * 100)}%`);
  opacity.addEventListener("input", () => {
    pct.textContent = `${opacity.value}%`;
    o.live?.({ backgroundOpacity: Number(opacity.value) / 100 });
  });
  opacity.addEventListener("change", () => change({ backgroundOpacity: Number(opacity.value) / 100 }));
  const boxRow = switchRow(
    "cap-box",
    t("captionStyle.boxSwitch"),
    box,
    () => {
      if (box) {
        panelState.backgroundColor = st.backgroundColor;
        change({ backgroundColor: undefined });
      } else change({ backgroundColor: panelState.backgroundColor ?? "#000000" });
    },
    [swatchField(st.backgroundColor ?? "#000000", (v) => change({ backgroundColor: v }), t("captionStyle.boxColorTip")), h("span", { class: "csp-opacity", "data-tip": t("captionStyle.opacity") }, opacity, pct)],
  );
  const upper = switchRow("cap-upper", t("captionStyle.upperSwitch"), st.uppercase, () => change({ uppercase: !st.uppercase }));

  // Font and weight; size, spacing and the two colors; then the four effects as tiles of one
  // size (each shows its own settings while it is on).
  return h(
    "section",
    { class: "csp-sec", "data-sec": "text" },
    head(t("captionStyle.text")),
    h("div", { class: "csp-text" }, fontCol, fields, h("div", { class: "csp-effects" }, outline, shadow, boxRow, upper)),
  );
}
