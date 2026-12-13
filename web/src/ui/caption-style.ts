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
import { CAPTION_ANIMATIONS, CAPTION_PARAM_LABEL, type CaptionParam } from "../../../src/core/captions.js";
import { CAPTION_LOOKS, captionLookStyle, currentCaptionLook, type CaptionLook } from "../../../src/core/caption-looks.js";
import type { SubtitleStyle } from "../../../src/schema/project.js";
import { fontInput } from "../system-fonts.js";
import { applyMyCaptionStyle, hasMyCaptionStyle, saveMyCaptionStyle } from "../caption-defaults.js";
import { customCaptionState } from "../engine/subtitles.js";
import { askAssistant } from "./chat.js";
import { h } from "./dom.js";
import { iconButton } from "./icons.js";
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
  const spans = words.map((w) => h("i", {}, w));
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
  return box;
}

/**
 * The animations as cards, each showing how it moves the spoken word; the
 * project's ✦ animation made by the AI, and "+ ask the AI" for a new one.
 */
export function captionAnimationCards(st: SubtitleStyle, change: Change, done?: () => void): HTMLElement {
  const card = (a: { id: SubtitleStyle["animation"]; label: string; hint: string }) =>
    h(
      "button",
      {
        type: "button",
        class: `cs-anim-card${st.animation === a.id ? " on" : ""}${a.id === "custom" ? " ai" : ""}`,
        "data-anim": a.id,
        "data-tip": a.hint,
        onclick: () => {
          if (st.animation !== a.id) change({ animation: a.id });
          done?.();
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
      onclick: () => {
        done?.();
        askNewCaptionAnimation();
      },
    },
    h("span", { class: "cs-anim-name" }, "✦"),
    h("span", { class: "cs-anim-txt" }, `＋ ${t("captionCustom.askNew")}`),
  );
  return h("div", { class: "cs-anim-cards", role: "listbox" }, ...captionAnimationChoices(st).map(card), ask);
}

/** One line / two lines / only the spoken word, as cards with a small vertical screen showing each. */
export function captionLineCards(st: SubtitleStyle, change: Change): HTMLElement {
  const words = t("captionBar.sample").split(" ");
  const modes = [
    { id: "one", label: t("captionBar.oneLine"), tip: t("captionStyle.lineOne"), lines: [words.join(" ")] },
    { id: "two", label: t("captionBar.twoLines"), tip: t("captionStyle.lineTwo"), lines: [words.slice(0, 2).join(" "), words.slice(2).join(" ") || words.join(" ")] },
    { id: "word", label: t("captionBar.word"), tip: t("captionStyle.lineWord"), lines: [words[Math.min(1, words.length - 1)]] },
  ] as const;
  return h(
    "div",
    { class: "cs-line-cards", role: "listbox" },
    ...modes.map((m) =>
      h(
        "button",
        { type: "button", class: `cs-line-card${st.lines === m.id ? " on" : ""}`, "data-lines": m.id, "data-tip": m.tip, onclick: () => change({ lines: m.id }) },
        h("span", { class: `cs-phone${m.id === "word" ? " big" : ""}` }, ...m.lines.map((l) => h("span", {}, l))),
        h("span", { class: "cs-anim-name" }, m.label),
      ),
    ),
  );
}

/** The text panel: weight, italic and capitals, color, outline (color and px), shadow, letter spacing, box. */
export function captionTextPanel(st: SubtitleStyle, change: Change, spacing: HTMLElement): HTMLElement {
  const weight = h(
    "span",
    { class: "seg cs-weight" },
    h("button", { type: "button", class: `sm${!st.bold ? " on" : ""}`, "data-weight": "regular", onclick: () => change({ bold: false }) }, t("captionBar.regular")),
    h("button", { type: "button", class: `sm${st.bold ? " on" : ""}`, "data-weight": "bold", style: { fontWeight: "800" }, onclick: () => change({ bold: true }) }, t("captionBar.extraBold")),
  );
  const row = (label: string, ...els: (HTMLElement | null)[]) => h("div", { class: "cs-prow" }, h("span", {}, label), h("span", { class: "cs-row" }, ...els));
  return h(
    "div",
    { class: "cs-text-panel" },
    h("div", { class: "cs-ph" }, t("captionStyle.text")),
    weight,
    (() => {
      const toggles = captionTextToggles(st, change);
      toggles.querySelector('[data-toggle="bold"]')?.remove();
      return toggles;
    })(),
    row(t("captionStyle.color"), colorWell(st.color, (v) => change({ color: v }), t("captionStyle.color"))),
    row(t("captionStyle.outline"), colorWell(st.outlineColor, (v) => change({ outlineColor: v }), t("captionStyle.outline")), outlineScrub(st, change)),
    row(t("captionBar.spacing"), spacing),
    row(t("captionBar.box"), captionBoxControls(st, change)),
  );
}
