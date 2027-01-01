/** S3. Text: cuts by the text (docs/AI-JOURNEY.md 11), on the draft: nothing is cut in the project yet. */
import {
  draftCuts,
  fixTranslation,
  kindOn,
  setField,
  summaryInstruction,
  summaryTarget,
  syncScriptToText,
  targetSeconds,
  textPhrases,
  untranslated,
  value,
  withTranslation,
  type JourneyDraft,
  type TextPhrase,
} from "../../../../../src/core/journey-draft.js";
import { CUT_KIND_FIELD, reviewField } from "../../../../../src/core/journey.js";
import type { ScriptDoc, ScriptToken } from "../../../../../src/core/script.js";
import { PAUSE_CUT_DEFAULT, reviewSavings, type CutKind, type ReviewCut } from "../../../../../src/core/text-journey.js";
import { t, tn } from "../../../../../src/i18n/index.js";
import { api } from "../../../api.js";
import { spinner } from "../../ai-busy.js";
import { h } from "../../dom.js";
import { iconButton, inlineIcon } from "../../icons.js";
import { pauseCombo } from "../../pause-combo.js";
import { languageName as translateLabelName, openTranslateMenu, popover, spokenLanguage, translateLabel } from "../../caption-lines.js";
import { fmtClock, ScriptView, type ScriptMark } from "../../script-view.js";
import { kindColor } from "../../text-steps/cuts.js";
import { chooseEngine, preferredEngine } from "../../transcribe-engine.js";
import { askInput, revise } from "../ask.js";
import { nextSpec } from "../step-footer.js";
import { seg, switchEl } from "../controls.js";
import { registerJourneyScreen } from "../journey-mode.js";
import { sourceMark, valueLabel } from "../source-mark.js";
import type { JourneyCtx } from "../types.js";

const KINDS: CutKind[] = ["pausa", "hesitacao", "som", "repeticao", "erro", "fora"];
const LEVELS = ["summary", "tight", "standard", "light", "manual"] as const;
const SENTENCE_END = /[.?!…]["'”’)\]]*$/;
const HAND = "#8a8f98";
/** The target's presets (seconds). */
const TARGETS = [30, 60, 90, 180];
/** Most phrases one translate request sends. */
const TRANSLATE_BATCH = 200;

/** "1:30" / "90" / "1m30" → seconds; NaN when it is not a length. */
export function parseLength(v: string): number {
  const s = v.trim().toLowerCase().replace(",", ".");
  let m = /^(\d+):([0-5]?\d)$/.exec(s);
  if (m) return Number(m[1]) * 60 + Number(m[2]);
  m = /^(\d+)\s*m(?:in)?\s*(?:(\d+)\s*s?)?$/.exec(s);
  if (m) return Number(m[1]) * 60 + Number(m[2] ?? 0);
  m = /^(\d+(?:\.\d+)?)\s*s?$/.exec(s);
  return m ? Math.round(Number(m[1])) : NaN;
}

/** The keys of the sentence around a token (kept words only). */
function sentenceKeys(doc: ScriptDoc, key: string): string[] {
  const i = doc.tokens.findIndex((k) => k.key === key);
  if (i < 0) return [];
  const asset = doc.tokens[i].assetId;
  let a = i;
  while (a > 0 && doc.tokens[a - 1].assetId === asset && !(doc.tokens[a - 1].kind === "word" && SENTENCE_END.test(doc.tokens[a - 1].text))) a--;
  let b = i;
  while (b < doc.tokens.length - 1 && doc.tokens[b + 1].assetId === asset && !(doc.tokens[b].kind === "word" && SENTENCE_END.test(doc.tokens[b].text))) b++;
  return doc.tokens.slice(a, b + 1).filter((k) => !k.cut).map((k) => k.key);
}

/** The script kept true to the text (7.3); lines whose speech is all cut go to "removed". */
export function syncDraft(d: JourneyDraft, doc: ScriptDoc, cuts: Set<string>): JourneyDraft {
  if (!d.script) return d;
  const r = syncScriptToText(d.script, doc, cuts);
  if (r.script === d.script && !r.removed.length) return d;
  const removedAfter = { ...d.removedAfter };
  for (const b of r.removed) {
    const i = d.script.beats.findIndex((x) => x.id === b.id);
    removedAfter[b.id] = i > 0 ? d.script.beats[i - 1].id : null;
  }
  return { ...d, script: r.script, removedBeats: [...d.removedBeats.filter((x) => !r.removed.some((y) => y.id === x.id)), ...r.removed], removedAfter };
}

/** Every cut key of the draft on this doc (the cuts that are on, plus the hand cuts). */
function allCuts(d: JourneyDraft, doc: ScriptDoc, cuts: ReviewCut[]): Set<string> {
  const keys = new Set<string>();
  for (const c of cuts) if (c.enabled) for (const k of c.keys) keys.add(k);
  for (const k of d.text.cut) keys.add(k);
  return keys;
}

function mount(host: { main: HTMLElement; side: HTMLElement }, ctx: JourneyCtx): () => void {
  const { main, side } = host;
  const drops: (() => void)[] = [];
  let view: ScriptView | null = null;
  let fixMode = false;
  let summarising = false;
  let translating: { error?: string } | null = null;
  let translateTry = 0;
  let closed = false;
  const idea = h("div", { class: "jm-idea" });
  const counters = h("div", { class: "jm-counters" });
  const kinds = h("div", { class: "jm-kinds" });
  // The toolbar stays on top while the text scrolls under it.
  const tbar = h("div", { class: "jm-tbar" }, counters, kinds);
  const textHost = h("div", { class: "jm-text" });
  const both = h("div", { class: "jm-both", hidden: true });
  const becomes = h("div", { class: "jm-becomes" });
  main.append(idea, tbar, textHost, both);
  side.append(h("h3", { class: "jm-h3" }, t("journey.text.becomes")), becomes, askInput({ placeholder: t("journey.text.ask"), where: { step: "text" }, ctx }));

  const cutsNow = (): { doc: ScriptDoc; cuts: ReviewCut[] } => {
    const doc = ctx.doc();
    return { doc, cuts: draftCuts(ctx.draft(), doc, ctx.scripts()) };
  };
  /** Applies a text change and keeps the script true to it. */
  const change = (fn: (d: JourneyDraft) => JourneyDraft) => {
    ctx.update((d) => {
      const n = fn(d);
      const doc = ctx.doc();
      return syncDraft(n, doc, allCuts(n, doc, draftCuts(n, doc, ctx.scripts())));
    });
    paint();
  };

  const levelControl = (): HTMLElement => {
    const d = ctx.draft();
    const lv = value(d, "text.level") ?? "standard";
    const control = seg(
      [...LEVELS].reverse().map((l) => ({
        value: l,
        label: valueLabel("text.level", l),
        ...(l === "summary" ? (ctx.canAsk() ? { tip: t("journey.text.summaryUpTo", { n: summaryTarget(d) }) } : { disabled: true, tip: t("journey.ask.off") }) : {}),
      })),
      lv,
      (l) => void pickLevel(l as (typeof LEVELS)[number]),
      { act: "level", label: t("journey.field.text.level") },
    );
    const wrap = h("span", { class: "jm-level-wrap", "data-field": "text.level" }, h("span", { class: "jm-muted" }, t("journey.field.text.level")), control);
    const m = sourceMark({ field: "text.level", ctx, control });
    if (m) wrap.append(m);
    return wrap;
  };

  /** The target length (11, control 5b): presets, free, or typed as m:ss. */
  const targetControl = (): HTMLElement => {
    const d = ctx.draft();
    const n = targetSeconds(d);
    const b = h(
      "button",
      { type: "button", class: `btn sm jm-target${n ? " set" : ""}`, "data-act": "target", "data-field": "text.target", "data-tip": t("journey.text.targetTip") },
      h("span", { class: "jm-muted" }, t("journey.text.target")),
      h("b", { class: "jm-num" }, n ? fmtClock(n) : t("journey.text.targetFree")),
      inlineIcon("down", 12),
    );
    b.onclick = () => openTarget(b);
    const wrap = h("span", { class: "jm-target-wrap" }, b);
    const m = sourceMark({ field: "text.target", ctx, control: b });
    if (m) wrap.append(m);
    return wrap;
  };
  const setTarget = (sec: number) => {
    const before = targetSeconds(ctx.draft());
    change((d) => setField(d, "text.target", String(Math.max(0, Math.round(sec))), "chose"));
    // A summary follows its target: made again for the new length.
    if (value(ctx.draft(), "text.level") === "summary" && targetSeconds(ctx.draft()) !== before) void makeSummary();
  };
  const openTarget = (anchor: HTMLElement) => {
    const cur = targetSeconds(ctx.draft());
    const preset = (sec: number, label: string) => {
      const on = sec ? cur === sec : !cur;
      const p = h("button", { type: "button", class: `jm-preset${on ? " on" : ""}`, "data-act": "target-preset", "data-value": String(sec), "aria-pressed": String(on) }, label);
      p.onclick = () => {
        close();
        setTarget(sec);
      };
      return p;
    };
    const input = h("input", { type: "text", class: "jm-input jm-target-input", "data-act": "target-input", value: cur ? fmtClock(cur) : "", placeholder: "m:ss", "aria-label": t("journey.text.targetTitle") }) as HTMLInputElement;
    const bad = h("span", { class: "jm-error", hidden: true }, t("journey.text.targetBad"));
    const commit = () => {
      const v = parseLength(input.value);
      if (!Number.isFinite(v) || v < 5 || v > 7200) {
        bad.hidden = false;
        return;
      }
      close();
      setTarget(v);
    };
    input.onkeydown = (e) => {
      e.stopPropagation();
      if (e.key === "Enter") commit();
    };
    const ok = h("button", { type: "button", class: "btn sm", "data-act": "target-ok" }, t("journey.text.targetOk"));
    ok.onclick = commit;
    const close = popover(anchor, [
      h(
        "div",
        { class: "jm-target-pop" },
        h("div", { class: "jm-small-caps" }, t("journey.text.targetTitle")),
        h("div", { class: "jm-presets" }, ...TARGETS.map((x) => preset(x, fmtClock(x))), preset(0, t("journey.text.targetFree"))),
        h("div", { class: "jm-row" }, h("span", { class: "jm-muted" }, t("journey.text.targetType")), input, ok),
        bad,
        h("p", { class: "jm-muted" }, t("journey.text.targetTip")),
      ),
    ]);
    window.setTimeout(() => input.focus(), 0);
  };

  /** The language of the translation (11.4): the captions' language, picked here. */
  const translateControl = (): HTMLElement => {
    const d = ctx.draft();
    const spoken = spokenLanguage(ctx.scripts());
    const lang = value(d, "captions.language") ?? "spoken";
    const on = lang !== "spoken";
    const b = h(
      "button",
      { type: "button", class: `btn sm jm-translate${on ? " on" : ""}`, "data-act": "jm-translate", "data-field": "captions.language", ...(ctx.canAsk() || on ? {} : { "data-tip": t("journey.ask.off") }) },
      translating && !translating.error ? spinner(13) : inlineIcon("globe", 13),
      h("span", {}, translateLabel(on ? lang : undefined)),
    ) as HTMLButtonElement;
    b.disabled = !ctx.canAsk() && !on;
    b.onclick = () =>
      openTranslateMenu(b, {
        spoken,
        current: on ? lang : "",
        pick: (code) => {
          const next = !code || code.split("-")[0] === spoken ? "spoken" : code;
          translateTry = 0;
          change((x) => {
            const y = setField(x, "captions.language", next, "chose");
            return { ...y, text: { ...y.text, view: next === "spoken" ? "original" : y.text.view && y.text.view !== "original" ? y.text.view : "both" } };
          });
        },
      });
    const wrap = h("span", { class: "jm-translate-wrap" }, b);
    const m = sourceMark({ field: "captions.language", ctx, size: 12, control: b });
    if (m) wrap.append(m);
    return wrap;
  };

  const makeSummary = async () => {
    summarising = true;
    paint();
    try {
      // Never an empty instruction: the revise route refuses one (it was the "schema" error).
      await revise(ctx, { step: "text" }, summaryInstruction(ctx.draft()));
    } catch (e) {
      ctx.message(t("journey.text.summaryFailed", { error: (e as Error).message || "?" }), "error");
    }
    summarising = false;
    change((d) => d);
  };
  const pickLevel = async (l: (typeof LEVELS)[number]) => {
    const from = value(ctx.draft(), "text.level");
    change((d) => ({ ...setField(d, "text.level", l, "chose"), text: { ...d.text, keep: [], kinds: {} } }));
    if (l === "summary" && from !== "summary") await makeSummary();
  };

  const paintCounters = (doc: ScriptDoc, cuts: ReviewCut[]) => {
    const d = ctx.draft();
    const on = cuts.filter((c) => c.enabled);
    const handKeys = new Set(d.text.cut);
    const handSec = doc.tokens.filter((k) => handKeys.has(k.key) && !k.cut).reduce((s, k) => s + Math.max(0, k.end - k.start), 0);
    const total = doc.tokens.length ? Math.max(...doc.tokens.map((k) => k.end)) - Math.min(...doc.tokens.map((k) => k.start)) : 0;
    const after = Math.max(0, total - reviewSavings(doc, on) - handSec);
    // Each run of words struck by hand counts as one cut, like a proposed one.
    let handRuns = 0;
    doc.tokens.forEach((k, i) => {
      if (handKeys.has(k.key) && !k.cut && !(i > 0 && handKeys.has(doc.tokens[i - 1].key))) handRuns++;
    });
    const target = targetSeconds(d);
    const over = !!target && after > target + 0.5;
    const fix = h("button", { type: "button", class: `btn sm${fixMode ? " on" : ""}`, "data-act": "fix-word", "aria-pressed": String(fixMode) }, inlineIcon("pencil", 13), t("journey.text.fix"));
    fix.onclick = () => {
      fixMode = !fixMode;
      paint();
    };
    // "Edit the text" (11.5): the full text editor, with this step's cuts as its proposals.
    const edit = h("button", { type: "button", class: "btn sm jm-edit-text", "data-act": "edit-text", "data-tip": t("journey.text.editTip") }, inlineIcon("textTool", 13), t("journey.text.edit")) as HTMLButtonElement;
    edit.disabled = !d.plan || !!d.build || !!ctx.stretch();
    edit.onclick = () => void ctx.editText();
    // Sound files taken as music were not transcribed (music-check.ts): one click transcribes them anyway.
    const music = (ctx.start()?.material ?? []).filter((m) => m.music && d.request.material.includes(m.id) && !ctx.scripts().has(m.id));
    const musicBtn = music.length
      ? iconButton(
          "audio",
          t("journey.text.musicTip", { names: music.map((m) => m.name).join(", ") }),
          () => {
            musicBtn!.disabled = true;
            void api.transcribeEngines().then(async (engines) => {
              const engine = preferredEngine(engines);
              if (!engine) return ctx.openSettings("transcricao");
              for (const m of music) await api.transcribe(m.id, { engine }).catch((e) => ctx.message((e as Error).message, "error"));
            });
          },
          { cls: "sm flat", data: { act: "music-transcribe" } },
        )
      : null;
    counters.replaceChildren(
      h(
        "span",
        { class: "jm-stat" },
        h("b", { class: "jm-length" }, fmtClock(total)),
        h("span", { class: "jm-muted" }, "→"),
        h("b", { class: `jm-length jm-after${over ? " over" : ""}`, "data-act": "length-after", ...(over ? { "data-tip": t("journey.text.overTarget", { target: fmtClock(target!) }) } : {}) }, fmtClock(after)),
        on.length + handRuns || !d.text.edited ? h("span", { class: "jm-cut-count jm-muted" }, `· ${tn("journey.text.cuts", on.length + handRuns)}`) : null,
        d.text.edited ? h("span", { class: "jm-edited", "data-act": "text-edited", "data-tip": t("journey.text.editedTip") }, inlineIcon("pencil", 12), t("journey.text.edited")) : null,
      ),
      h("span", { class: "jm-gap" }),
      levelControl(),
      targetControl(),
      translateControl(),
      ...(musicBtn ? [musicBtn] : []),
      fix,
      edit,
    );
  };

  const paintKinds = (cuts: ReviewCut[]) => {
    const d = ctx.draft();
    const chips: HTMLElement[] = [];
    const analysing = [...ctx.scripts().values()].some((s) => !s.analysis);
    for (const k of KINDS) {
      const of = cuts.filter((c) => c.kind === k);
      if (!of.length && k !== "pausa") continue;
      if (k === "pausa" && !of.length && value(d, "text.level") === "manual") continue;
      const on = kindOn(d, k);
      const field = CUT_KIND_FIELD[k as keyof typeof CUT_KIND_FIELD];
      // The switch is the kind's field (asked in the request, or a habit, it shows here already set).
      const sw = switchEl(
        on,
        (v) =>
          change((x) => {
            const { [k]: _old, ...kinds } = x.text.kinds;
            const y = setField(x, field, v ? "yes" : "no", "chose");
            return { ...y, text: { ...y.text, kinds } };
          }),
        { label: t(`journey.kind.cut.${k}` as "journey.kind.cut.pausa") },
      );
      const count = analysing && k !== "pausa" && !of.length ? spinner(12) : h("span", { class: "jm-kind-n" }, String(of.filter((c) => c.enabled).length));
      const chip = h("div", { class: "jm-kind", "data-act": "kind", "data-kind": k }, h("span", { class: "jm-dot", style: `background:${kindColor(k)}` }), h("span", {}, t(`journey.kind.cut.${k}` as "journey.kind.cut.pausa")), count, sw);
      chip.dataset.field = field;
      if (k !== "pausa") {
        const km = sourceMark({ field, ctx, size: 12, control: sw });
        if (km) chip.append(km);
      }
      if (k === "pausa") {
        const pause = Number(value(d, "text.pause") ?? PAUSE_CUT_DEFAULT) || PAUSE_CUT_DEFAULT;
        const combo = pauseCombo(pause, (v) => change((x) => setField(x, "text.pause", String(v), "chose")), { act: "pause" });
        combo.dataset.field = "text.pause";
        chip.append(combo);
        const m = sourceMark({ field: "text.pause", ctx });
        if (m) chip.append(m);
      }
      chips.push(chip);
    }
    const jz = value(d, "text.jumpZoom") === "yes";
    const zoom = h(
      "div",
      { class: "jm-kind", "data-field": "text.jumpZoom", "data-tip": t("journey.text.jumpZoomTip") },
      h("span", {}, t("journey.text.jumpZoom")),
      switchEl(jz, (v) => change((x) => setField(x, "text.jumpZoom", v ? "yes" : "no", "chose")), { act: "jump-zoom", label: t("journey.text.jumpZoom") }),
    );
    const zm = sourceMark({ field: "text.jumpZoom", ctx });
    if (zm) zoom.append(zm);
    chips.push(zoom);
    if (translated(d)) {
      chips.push(h("span", { class: "jm-gap" }));
      chips.push(
        seg(
          (["original", "both", "translation"] as const).map((v) => ({ value: v, label: t(`journey.text.view.${v}` as "journey.text.view.both") })),
          viewOf(d),
          (v) => change((x) => ({ ...x, text: { ...x.text, view: v as "original" | "both" | "translation" } })),
          { act: "text-view", label: t("journey.text.view") },
        ),
      );
    }
    kinds.replaceChildren(...chips);
  };

  const translated = (d: JourneyDraft) => (value(d, "captions.language") ?? "spoken") !== "spoken";
  const viewOf = (d: JourneyDraft) => (translated(d) ? (d.text.view ?? "both") : "original");

  /** Translates the phrases not yet translated into the captions' language (one request per batch). */
  const ensureTranslation = (phrases: TextPhrase[]) => {
    const d = ctx.draft();
    const lang = value(d, "captions.language");
    if (!lang || lang === "spoken" || translating || !ctx.canAsk()) return;
    const tr = d.text.translation?.language === lang ? d.text.translation : undefined;
    const todo = untranslated(phrases, tr);
    if (!todo.length || translateTry > 2) return;
    translating = {};
    translateTry++;
    void (async () => {
      try {
        for (let i = 0; i < todo.length; i += TRANSLATE_BATCH) {
          const part = todo.slice(i, i + TRANSLATE_BATCH);
          const a = await api.textAiTranslate({ language: lang, items: part.map((p) => ({ text: p.text })) });
          if (closed || value(ctx.draft(), "captions.language") !== lang) return;
          ctx.update((x) => withTranslation(x, lang, part, a.texts));
          translateTry = 0;
          paint();
        }
        translating = null;
      } catch (e) {
        translating = { error: (e as Error).message || "?" };
      }
      if (!closed) paint();
    })();
  };

  /** The speech in phrases next to its translation (11.4); a cut phrase is struck on both sides. */
  const paintBoth = (doc: ScriptDoc, cuts: ReviewCut[]) => {
    const d = ctx.draft();
    const lang = value(d, "captions.language")!;
    const fixes = new Map(d.text.fixes);
    const phrases = textPhrases(doc, fixes);
    ensureTranslation(phrases);
    const cutBy = new Map<string, string>();
    for (const c of cuts) if (c.enabled) for (const k of c.keys) cutBy.set(k, c.id);
    const hand = new Set(d.text.cut);
    const isCut = (k: string) => cutBy.has(k) || hand.has(k);
    const kindOf = new Map(cuts.map((c) => [c.id, c.kind]));
    const tr = d.text.translation?.language === lang ? d.text.translation : undefined;
    const showSaid = viewOf(d) === "both";
    const spoken = spokenLanguage(ctx.scripts());
    const head = h(
      "div",
      { class: `jm-both-row jm-both-head${showSaid ? "" : " one"}` },
      h("span", {}),
      ...(showSaid ? [h("span", {}, t("journey.text.col.said", { language: spoken ? translateLabelName(spoken) : "—" }))] : []),
      h("span", {}, t("journey.text.col.translation", { language: translateLabelName(lang) })),
    );
    const rows = phrases.map((p) => {
      const allCut = p.keys.every(isCut);
      const words = p.keys.map((k) => {
        const tok = doc.tokens.find((x) => x.key === k)!;
        const id = cutBy.get(k);
        const w = h("span", { class: `jm-w${isCut(k) ? " cut" : ""}`, "data-key": k, ...(id ? { style: `--cut:${kindColor(kindOf.get(id)!)}` } : hand.has(k) ? { style: `--cut:${HAND}` } : {}) }, fixes.get(k) ?? tok.text);
        // Here a click cuts the phrase (what is translated as one piece), not the whole sentence.
        w.onclick = (ev) =>
          id
            ? marks.onMark(id)
            : hand.has(k)
              ? change((x) => ({ ...x, text: { ...x.text, cut: x.text.cut.filter((c) => !p.keys.includes(c)) } }))
              : fixMode
                ? marks.onWord(k, ev)
                : change((x) => ({ ...x, text: { ...x.text, cut: [...x.text.cut, ...p.keys.filter((c) => !x.text.cut.includes(c))] } }));
        return w;
      });
      const e = tr?.phrases[p.key];
      const stale = !e || (!e.fixed && e.from !== p.text);
      const out = h(
        "span",
        { class: `jm-tr${allCut ? " cut" : ""}${e?.fixed ? " fixed" : ""}${stale ? " pending" : ""}`, "data-act": "translation", "data-key": p.key, tabindex: "0", "data-tip": e?.fixed ? t("journey.text.fixedTranslation") : t("journey.text.fixTranslation") },
        e && !stale ? e.text : translating && !translating.error ? spinner(12) : e?.text ?? "…",
      );
      out.onclick = () => editTranslation(out, p);
      out.onkeydown = (ev) => {
        if (ev.key === "Enter") editTranslation(out, p);
      };
      return h(
        "div",
        { class: `jm-both-row${showSaid ? "" : " one"}${allCut ? " all-cut" : ""}`, "data-phrase": p.key },
        h("span", { class: "jm-both-t" }, fmtClock(p.start)),
        ...(showSaid ? [h("span", { class: "jm-said", "data-act": "sentence" }, ...words.flatMap((w, i) => (i ? [" ", w] : [w])))] : []),
        out,
      );
    });
    const fail = translating?.error
      ? (() => {
          const again = h("button", { type: "button", class: "btn sm", "data-act": "translate-retry" }, t("journey.ask.retry"));
          again.onclick = () => {
            translating = null;
            translateTry = 0;
            paint();
          };
          return [h("div", { class: "jm-error jm-tr-error", role: "alert" }, inlineIcon("warning", 13), h("span", {}, t("journey.text.translateFailed", { error: translating.error })), again)];
        })()
      : [];
    both.replaceChildren(...fail, head, ...rows);
  };

  const editTranslation = (el: HTMLElement, p: TextPhrase) => {
    if (el.querySelector("textarea")) return;
    const cur = ctx.draft().text.translation?.phrases[p.key]?.text ?? "";
    const area = h("textarea", { class: "jm-input jm-tr-input", rows: 2, "aria-label": t("journey.text.fixTranslation") }) as HTMLTextAreaElement;
    area.value = cur;
    el.replaceChildren(area);
    area.focus();
    area.select();
    let done = false;
    const finish = (save: boolean) => {
      if (done) return;
      done = true;
      if (save && area.value.trim() !== cur) ctx.update((x) => fixTranslation(x, p, area.value));
      paint();
    };
    area.onkeydown = (e) => {
      e.stopPropagation();
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        finish(true);
      } else if (e.key === "Escape") finish(false);
    };
    area.onblur = () => finish(true);
  };

  /** A click on a struck word brings its cut back; on a word, cuts its sentence (both views). */
  const actions = {
    onMark: (id: string) => {
      if (fixMode) return;
      const doc = ctx.doc();
      if (id.startsWith("hand:")) {
        const keys = new Set(sentenceKeys(doc, id.slice(5)));
        keys.add(id.slice(5));
        change((x) => ({ ...x, text: { ...x.text, cut: x.text.cut.filter((k) => !keys.has(k)) } }));
      } else change((x) => ({ ...x, text: { ...x.text, keep: x.text.keep.includes(id) ? x.text.keep.filter((k) => k !== id) : [...x.text.keep, id] } }));
    },
    onWord: (key: string, ev: MouseEvent) => {
      if (fixMode) return fixWord(key, ev.target as HTMLElement);
      const keys = sentenceKeys(ctx.doc(), key);
      change((x) => ({ ...x, text: { ...x.text, cut: [...x.text.cut, ...keys.filter((k) => !x.text.cut.includes(k))] } }));
    },
  };
  const marks = actions;

  const paintText = (doc: ScriptDoc, cuts: ReviewCut[]) => {
    const d = ctx.draft();
    if (summarising) {
      textHost.replaceChildren(h("div", { class: "jm-busy-line" }, spinner(14), t("journey.text.summarising")));
      textHost.hidden = false;
      both.hidden = true;
      view?.destroy();
      view = null;
      return;
    }
    if (viewOf(d) !== "original") {
      textHost.hidden = true;
      both.hidden = false;
      paintBoth(doc, cuts);
      return;
    }
    textHost.hidden = false;
    both.hidden = true;
    if (translated(d)) ensureTranslation(textPhrases(doc, new Map(d.text.fixes)));
    const marks = new Map<string, ScriptMark>();
    for (const c of cuts) if (c.enabled) for (const k of c.keys) marks.set(k, { look: "struck", color: kindColor(c.kind), id: c.id });
    for (const k of d.text.cut) if (!marks.has(k)) marks.set(k, { look: "struck", color: HAND, id: `hand:${k}` });
    const fixes = new Map(d.text.fixes);
    const fixed: ScriptDoc = fixes.size ? { ...doc, tokens: doc.tokens.map((k) => (fixes.has(k.key) ? { ...k, text: fixes.get(k.key)! } : k)), blocks: doc.blocks.map((b) => ({ ...b, tokens: b.tokens.map((k) => (fixes.has(k.key) ? { ...k, text: fixes.get(k.key)! } : k)) })) } : doc;
    // Edited in the text editor (11.5): what it removed is gone from the edit, not shown struck here.
    const shown: ScriptDoc = d.text.edited ? { ...fixed, tokens: fixed.tokens.filter((k) => !k.cut), blocks: fixed.blocks.map((b) => ({ ...b, tokens: b.tokens.filter((k) => !k.cut) })).filter((b) => b.tokens.length) } : fixed;
    const names = new Map(ctx.store.project.assets.map((a) => [a.id, a.path.split(/[\\/]/).pop() ?? a.id]));
    const opts = {
      doc: shown,
      marks,
      asset: (id: string) => ({ name: names.get(id) ?? id }),
      onMark: actions.onMark,
      onWord: actions.onWord,
    };
    if (view) view.update(opts);
    else {
      textHost.replaceChildren();
      view = new ScriptView(textHost, opts);
    }
    textHost.dataset.act = "sentence";
  };

  const fixWord = (key: string, el: HTMLElement) => {
    const tok = ctx.doc().tokens.find((k) => k.key === key);
    if (!tok || tok.kind !== "word") return;
    const cur = new Map(ctx.draft().text.fixes).get(key) ?? tok.text;
    const input = h("input", { type: "text", class: "jm-fix-input", value: cur, "aria-label": t("journey.text.fix") }) as HTMLInputElement;
    const r = el.getBoundingClientRect();
    Object.assign(input.style, { position: "fixed", left: `${r.left}px`, top: `${r.top - 2}px`, minWidth: `${Math.max(60, r.width + 20)}px` });
    document.body.append(input);
    input.focus();
    input.select();
    const done = (save: boolean) => {
      if (!input.isConnected) return;
      const v = input.value.trim();
      input.remove();
      if (!save) return;
      change((x) => {
        const fixes = x.text.fixes.filter(([k]) => k !== key);
        if (v && v !== tok.text) fixes.push([key, v]);
        return { ...x, text: { ...x.text, fixes } };
      });
    };
    input.onkeydown = (e) => {
      e.stopPropagation();
      if (e.key === "Enter") done(true);
      else if (e.key === "Escape") done(false);
    };
    input.onblur = () => done(true);
  };

  const paintBecomes = (doc: ScriptDoc) => {
    const d = ctx.draft();
    const beats = d.script?.beats ?? [];
    becomes.replaceChildren(
      ...beats.map((b, i) => {
        const row = h("button", { type: "button", class: `jm-become t-${b.type}`, "data-act": "to-beat", "data-beat": b.id }, h("span", { class: "jm-num" }, String(i + 1)), h("span", { class: "jm-become-title" }, b.title), h("span", { class: "jm-muted" }, `${Math.round(b.seconds)} s`));
        row.onclick = () => {
          const w = b.words;
          if (!w || !view) return;
          const tok: ScriptToken | undefined = doc.tokens.find((k) => k.assetId === w.asset && (k.srcStart + k.srcEnd) / 2 >= w.from && !k.cut);
          if (tok) view.reveal(tok.key);
        };
        return row;
      }),
    );
  };

  /** The files of the request with speech that have no transcript yet. */
  const untranscribed = (): string[] => {
    const scripts = ctx.scripts();
    const start = ctx.start();
    return ctx.draft().request.material.filter((id) => {
      const m = start?.material.find((x) => x.id === id);
      return m && (m.type === "video" || m.type === "audio") && m.speech !== "no" && !scripts.has(id);
    });
  };

  const paintTranscribe = (): boolean => {
    const missing = untranscribed();
    if (!missing.length || ctx.doc().tokens.length) return false;
    const box = h("div", { class: "jm-transcribe" });
    const skip = h("button", { type: "button", class: "jm-link", "data-act": "text-skip" }, t("journey.text.skip"));
    skip.onclick = () => {
      ctx.update((x) => setField(setField(x, reviewField("text"), "no", "chose"), "text.on", "no", "chose"));
      ctx.next();
    };
    textHost.replaceChildren(box, skip);
    void api.transcribeEngines().then(async (engines) => {
      const pref = preferredEngine(engines);
      const engine = await chooseEngine(box, engines, { openSettings: () => ctx.openSettings("transcricao") });
      if (!engine && !pref) return;
      box.replaceChildren(h("div", { class: "jm-busy-line" }, spinner(14), t("journey.text.transcribing")));
      for (const id of missing) await api.transcribe(id, { engine: engine ?? pref! }).catch((e) => ctx.message((e as Error).message, "error"));
    });
    return true;
  };

  const paint = () => {
    const d = ctx.draft();
    idea.replaceChildren(...(d.script?.idea ? [inlineIcon("sparkle", 14), h("span", {}, d.script.idea)] : []));
    idea.hidden = !d.script?.idea;
    if (paintTranscribe()) {
      counters.replaceChildren();
      kinds.replaceChildren();
      both.hidden = true;
      view = null;
    } else {
      const { doc, cuts } = cutsNow();
      paintCounters(doc, cuts);
      paintKinds(cuts);
      paintText(doc, cuts);
      paintBecomes(doc);
    }
    ctx.setFooter({
      remove: { label: t("journey.remove.text"), tip: t("journey.remove.tip"), onClick: () => (ctx.removeStep("text"), ctx.next()) },
      next: nextSpec(ctx),
    });
  };

  // A summary asked on the first screen whose script keeps no speech (the planner did not
  // write one, or was not there): asked now, once, with the target. Read before the script
  // follows the text, which turns the speech no line covers into lines of its own (all of it).
  // The speech may be transcribed right here, after the screen opened: then it is asked when
  // the last transcript arrives (it was never asked, and the screen showed the whole talk cut).
  const first = ctx.draft();
  let summaryDue = value(first, "text.level") === "summary" && !first.script?.beats.some((b) => b.words) && ctx.canAsk();
  const askSummary = () => {
    if (!summaryDue || closed || !ctx.scripts().size || untranscribed().length) return;
    summaryDue = false;
    void makeSummary();
  };
  // The script follows the text once on entry (the plan's lines against what is cut now).
  change((d) => d);
  askSummary();
  drops.push(
    ctx.onEvent((ev) => {
      if (ev.type === "transcript" || (ev as { type: string }).type === "journey-start") {
        void ctx.loadScripts().then(() => {
          change((d) => d);
          askSummary();
        });
      }
    }),
  );
  return () => {
    closed = true;
    for (const fn of drops) fn();
    view?.destroy();
  };
}

registerJourneyScreen({ id: "text", mount });
