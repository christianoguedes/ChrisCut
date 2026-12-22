/** S8. Captions: how they look and what they say, on the draft (docs/AI-JOURNEY.md 16). Text mode's caption panel, unchanged. */
import { fieldStyle, setField, value, type JourneyDraft } from "../../../../../src/core/journey-draft.js";
import { captionPosition, lookKey } from "../../../../../src/core/journey.js";
import { buildScript, type ScriptDoc } from "../../../../../src/core/script.js";
import { frameSize, type SubtitleStyle } from "../../../../../src/schema/project.js";
import { t, tn } from "../../../../../src/i18n/index.js";
import { captionStartLook, captionWordKeys, fmtCaptionTime, openTranslateMenu, spokenLanguage, translateLabel } from "../../caption-lines.js";
import { captionLookChips, captionStylePanel } from "../../caption-style.js";
import { h } from "../../dom.js";
import { iconButton, inlineIcon } from "../../icons.js";
import { askInput } from "../ask.js";
import { seg } from "../controls.js";
import { registerJourneyScreen } from "../journey-mode.js";
import { markedControl, sourceMark, valueLabel } from "../source-mark.js";
import { nextSpec } from "../step-footer.js";
import type { JourneyCtx } from "../types.js";

/** Fields a patch of the look sets (16, control 5). */
const COVERED: [keyof SubtitleStyle, string, (v: unknown) => string | undefined][] = [
  ["lines", "captions.lines", (v) => (v === 1 || v === "one" ? "one" : v === 2 || v === "two" ? "two" : v === "word" || v === 0 ? "word" : undefined)],
  ["animation", "captions.animation", (v) => (typeof v === "string" ? v : undefined)],
  ["uppercase", "captions.uppercase", (v) => (typeof v === "boolean" ? (v ? "yes" : "no") : undefined)],
  ["color", "captions.color", (v) => (typeof v === "string" && /^#[0-9A-Fa-f]{6}$/.test(v) ? v.toUpperCase() : undefined)],
  ["highlightColor", "captions.highlight", (v) => (typeof v === "string" && /^#[0-9A-Fa-f]{6}$/.test(v) ? v.toUpperCase() : undefined)],
  ["fontFamily", "captions.font", (v) => (typeof v === "string" && v.trim() ? v.trim().slice(0, 40) : undefined)],
];

function mount(host: { main: HTMLElement; side: HTMLElement }, ctx: JourneyCtx): () => void {
  const { main, side } = host;
  let closed = false;
  let tab: "look" | "lines" = "look";
  let caret: { item: number; word: number } | null = null;
  let start: Partial<SubtitleStyle> = {};
  const head = h("div", { class: "jm-step-head" });
  const tabs = h("div", { class: "jm-tabs" });
  const marks = h("div", { class: "jm-look-src" });
  const body = h("div", { class: "jm-cap-body" });
  main.append(head, tabs, marks, body);
  const preview = h("div", { class: "jm-preview" });
  const chips = h("div", { class: "jm-chips" });
  side.append(preview, chips, h("div", { class: "jm-gap" }), askInput({ placeholder: t("journey.captions.ask"), where: { step: "captions" }, ctx }));
  ctx.showPreview(preview, { captions: true, onCaption: (patch) => change(patch) });

  const frame = () => frameSize(ctx.store.project);
  const look = (): SubtitleStyle => ({ ...ctx.store.project.subtitles.style, ...start, ...ctx.draft().captions.style, ...fieldStyle(ctx.draft(), ctx.store.project) });

  const change = (patch: Partial<SubtitleStyle>) => {
    ctx.update((d) => {
      const style = { ...d.captions.style, ...patch };
      let x: JourneyDraft = { ...d, captions: { ...d.captions, style } };
      x = setField(x, "captions.look", lookKey({ ...start, ...style }), "chose");
      for (const [k, f, conv] of COVERED) {
        if (!(k in patch)) continue;
        const v = conv(patch[k]);
        if (v) x = setField(x, f, v, "chose");
      }
      if (typeof patch.y === "number") {
        const pos = captionPosition(patch.y / frame().height);
        if (pos) x = setField(x, "captions.position", pos, "chose");
      }
      return x;
    }, "caption-look");
    paint();
  };

  /** The words of the caption lines and the Text step's key of each (the draft's cuts change clip ids, not asset + word). */
  const lines = (): { p: ReturnType<JourneyCtx["project"]>; keys: Map<number, (string | undefined)[]> } => {
    const p = ctx.project();
    const doc: ScriptDoc = buildScript(p, ctx.sources(), ctx.scripts());
    const byWord = new Map(ctx.doc().tokens.filter((k) => k.wordId !== undefined).map((k) => [`${k.assetId}:${k.wordId}`, k.key]));
    const ofDraft = new Map(doc.tokens.filter((k) => k.wordId !== undefined).map((k) => [k.key, byWord.get(`${k.assetId}:${k.wordId}`)]));
    const keys = new Map([...captionWordKeys(p, doc)].map(([i, row]) => [i, row.map((k) => (k ? ofDraft.get(k) : undefined))]));
    return { p, keys };
  };

  const setBreak = (key: string | undefined, on: boolean) => {
    if (!key) return;
    ctx.update((d) => ({ ...d, captions: { ...d.captions, breaks: [...d.captions.breaks.filter(([k]) => k !== key), [key, on]] } }));
    paint();
  };

  const fixWord = (key: string | undefined, el: HTMLElement, text: string) => {
    if (!key) return;
    const input = h("input", { type: "text", class: "jm-fix-input", value: text, "aria-label": t("journey.text.fix") }) as HTMLInputElement;
    el.replaceWith(input);
    input.focus();
    input.select();
    const done = (save: boolean) => {
      if (!input.isConnected) return;
      const v = input.value.trim();
      if (save && v && v !== text) ctx.update((d) => ({ ...d, text: { ...d.text, fixes: [...d.text.fixes.filter(([k]) => k !== key), [key, v]] } }));
      paint();
    };
    input.onkeydown = (e) => {
      e.stopPropagation();
      if (e.key === "Enter") done(true);
      else if (e.key === "Escape") done(false);
    };
    input.onblur = () => done(true);
  };

  const paintLines = () => {
    const { p, keys } = lines();
    const items = p.subtitles.items;
    if (!items.length) {
      body.replaceChildren(h("div", { class: "jm-empty" }, t("journey.captions.noLines")));
      return;
    }
    const at = caret;
    const split = iconButton("plus", t("journey.captions.split"), () => at && setBreak(keys.get(at.item)?.[at.word], true), { cls: "sm flat", data: { act: "cap-split" }, disabled: !at || at.word === 0 });
    const join = iconButton("undo", t("journey.captions.join"), () => at && setBreak(keys.get(at.item)?.[0], false), { cls: "sm flat", data: { act: "cap-join" }, disabled: !at || at.item === 0 });
    const rows = items.map((it, i) => {
      const words = it.words ?? [];
      const row = h("div", { class: "jm-cap-line", "data-act": "cap-line", "data-i": String(i), tabindex: "0" }, h("span", { class: "jm-muted" }, fmtCaptionTime(it.start)));
      const text = h("span", { class: "jm-cap-text" });
      if (!words.length) text.textContent = it.text;
      words.forEach((w, j) => {
        const span = h("span", { class: `jm-cap-word${at?.item === i && at.word === j ? " caret" : ""}`, "data-word": String(j) }, w.text);
        span.onclick = () => {
          caret = { item: i, word: j };
          paintLines();
          body.querySelector<HTMLElement>(`[data-act=cap-line][data-i="${i}"]`)?.focus();
        };
        span.ondblclick = () => fixWord(keys.get(i)?.[j], span, w.text);
        text.append(span, " ");
      });
      row.append(text);
      row.onkeydown = (e) => {
        if (!caret || caret.item !== i) return;
        if (e.key === "Enter") {
          e.preventDefault();
          e.stopPropagation();
          if (caret.word > 0) setBreak(keys.get(i)?.[caret.word], true);
        } else if (e.key === "Backspace" && caret.word === 0 && i > 0) {
          e.preventDefault();
          e.stopPropagation();
          setBreak(keys.get(i)?.[0], false);
        } else if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
          e.preventDefault();
          const n = Math.max(0, Math.min(words.length - 1, caret.word + (e.key === "ArrowRight" ? 1 : -1)));
          caret = { item: i, word: n };
          paintLines();
          body.querySelector<HTMLElement>(`[data-act=cap-line][data-i="${i}"]`)?.focus();
        }
      };
      return row;
    });
    body.replaceChildren(h("div", { class: "jm-cap-tools" }, split, join), ...rows);
  };

  const paintLook = () => {
    const st = look();
    const panel = captionStylePanel(st, change, {
      frame: frame(),
      message: (m) => ctx.message(m, "info"),
      style: () => look(),
      sample: () => ctx.project().subtitles.items[0]?.text ?? "",
    });
    const scroller = main.closest(".jm-main") ?? main;
    const top = scroller.scrollTop;
    body.replaceChildren(panel);
    scroller.scrollTop = top;
    chips.replaceChildren(captionLookChips(st, frame(), change));
  };

  const paintMarks = () => {
    const d = ctx.draft();
    const rows: HTMLElement[] = [];
    const show = (label: string, field: string, v: string) => {
      if (!d.plan?.fields[field]) return;
      const m = sourceMark({ field, ctx, size: 12 });
      if (!m) return;
      const val = h("button", { type: "button", class: "jm-link", "data-field-go": field }, v);
      val.onclick = () => body.querySelector(`[data-sec="${field.split(".")[1]}"], .csp-h`)?.scrollIntoView({ block: "nearest" });
      rows.push(markedControl(label, val, field, ctx));
    };
    const lk = value(d, "captions.look");
    if (lk) show(t("journey.captions.look"), "captions.look", Object.keys(d.captions.style).length ? t("journey.captions.custom") : t("journey.captions.fromPlan"));
    for (const [, f] of COVERED) {
      const v = value(d, f);
      if (v) show(t(`journey.field.${f}` as "journey.field.captions.lines"), f, valueLabel(f, v));
    }
    marks.replaceChildren(...rows);
    marks.hidden = !rows.length;
  };

  const paint = () => {
    if (closed) return;
    const d = ctx.draft();
    const spoken = spokenLanguage(ctx.scripts());
    const lang = value(d, "captions.language") ?? "spoken";
    const translate = h("button", { type: "button", class: "btn sm", "data-act": "translate", "data-field": "captions.language" }, inlineIcon("globe", 13), translateLabel(lang === "spoken" ? undefined : lang));
    translate.onclick = () => openTranslateMenu(translate, { spoken, current: lang === "spoken" ? "" : lang, pick: (code) => (ctx.update((x) => setField(x, "captions.language", !code || code === spoken ? "spoken" : code, "chose")), paint()) });
    const tm = sourceMark({ field: "captions.language", ctx, size: 12, control: translate });
    const what = seg(
      [
        { value: "all", label: t("journey.value.captions.what.all") },
        { value: "keywords", label: t("journey.value.captions.what.keywords"), ...(ctx.start()?.assistant ? {} : { disabled: true, tip: t("journey.captions.keywordsOff") }) },
        { value: "none", label: t("journey.captions.none") },
      ],
      value(d, "captions.on") === "no" ? "none" : (value(d, "captions.what") ?? "all"),
      (v) => {
        if (v === "none") ctx.update((x) => setField(x, "captions.on", "no", "chose"));
        else ctx.update((x) => ({ ...setField(value(x, "captions.on") === "no" ? setField(x, "captions.on", "yes", "chose") : x, "captions.what", v, "chose"), captions: { ...x.captions, what: v as "all" | "keywords" } }));
        paint();
      },
      { act: "what" },
    );
    const wm = sourceMark({ field: "captions.what", ctx, size: 12, control: what });
    head.replaceChildren(h("h1", { class: "jm-h1" }, t("journey.captions.title")), h("span", { class: "jm-row", "data-field": "captions.language" }, translate, ...(tm ? [tm] : [])), h("span", { class: "jm-row", "data-field": "captions.what" }, what, ...(wm ? [wm] : [])));
    const n = ctx.project().subtitles.items.length;
    tabs.replaceChildren(
      ...(["look", "lines"] as const).map((id) => {
        const b = h("button", { type: "button", class: `jm-tab${tab === id ? " on" : ""}`, "data-act": "tab", "data-tab": id, role: "tab", "aria-selected": String(tab === id) }, id === "look" ? t("journey.captions.tab.look") : tn("journey.captions.tab.lines", n));
        b.onclick = () => {
          tab = id;
          paint();
        };
        return b;
      }),
    );
    paintMarks();
    if (tab === "look") paintLook();
    else {
      chips.replaceChildren();
      paintLines();
    }
    ctx.setFooter({ remove: { label: t("journey.remove.captions"), tip: t("journey.remove.tip"), onClick: () => (ctx.removeStep("captions"), ctx.next()) }, next: nextSpec(ctx) });
  };

  // The starting look (16, "Data in").
  const d0 = ctx.draft();
  const planLook = d0.plan?.fields["captions.look"]?.data as Partial<SubtitleStyle> | undefined;
  // The starting look goes into the draft once, so the build applies what the preview shows.
  const adopt = (l: Partial<SubtitleStyle>) => {
    start = l;
    if (closed || !Object.keys(l).length || Object.keys(ctx.draft().captions.style).length) return;
    ctx.update((d) => ({ ...d, captions: { ...d.captions, style: { ...l } } }));
  };
  if (planLook && value(d0, "captions.look")) adopt({ ...planLook, ...(planLook.animation === "custom" ? { animation: "none" as const } : {}) });
  else if (!ctx.store.project.subtitles.items.length) void captionStartLook(ctx.store).then(adopt);
  paint();
  const off = ctx.onEvent((ev) => {
    const type = (ev as { type: string }).type;
    if (type === "journey-draft" || type === "transcript") paint();
  });
  return () => {
    closed = true;
    off();
  };
}

registerJourneyScreen({ id: "captions", mount });
