/** S3. Text: cuts by the text (docs/AI-JOURNEY.md 11), on the draft: nothing is cut in the project yet. */
import { draftCuts, setField, summaryTarget, syncScriptToText, value, type JourneyDraft } from "../../../../../src/core/journey-draft.js";
import { reviewField } from "../../../../../src/core/journey.js";
import type { ScriptDoc, ScriptToken } from "../../../../../src/core/script.js";
import { PAUSE_CUT_DEFAULT, reviewSavings, type CutKind, type ReviewCut } from "../../../../../src/core/text-journey.js";
import { t, tn } from "../../../../../src/i18n/index.js";
import { api } from "../../../api.js";
import { spinner } from "../../ai-busy.js";
import { h } from "../../dom.js";
import { inlineIcon } from "../../icons.js";
import { openMenu } from "../../menu.js";
import { pauseCombo } from "../../pause-combo.js";
import { fmtClock, ScriptView, type ScriptMark } from "../../script-view.js";
import { kindColor } from "../../text-steps/cuts.js";
import { chooseEngine, preferredEngine } from "../../transcribe-engine.js";
import { askInput, revise } from "../ask.js";
import { nextSpec } from "../step-footer.js";
import { switchEl } from "../controls.js";
import { registerJourneyScreen } from "../journey-mode.js";
import { sourceMark, valueLabel } from "../source-mark.js";
import type { JourneyCtx } from "../types.js";

const KINDS: CutKind[] = ["pausa", "hesitacao", "som", "repeticao", "erro", "fora"];
const LEVELS = ["summary", "tight", "standard", "light", "manual"] as const;
const SENTENCE_END = /[.?!…]["'”’)\]]*$/;
const HAND = "#8a8f98";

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
  const idea = h("div", { class: "jm-idea" });
  const counters = h("div", { class: "jm-counters" });
  const kinds = h("div", { class: "jm-kinds" });
  const textHost = h("div", { class: "jm-text" });
  const becomes = h("div", { class: "jm-becomes" });
  main.append(idea, counters, kinds, textHost);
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

  const levelButton = (): HTMLElement => {
    const d = ctx.draft();
    const lv = value(d, "text.level") ?? "standard";
    const label = lv === "summary" ? t("journey.text.summaryUpTo", { n: summaryTarget(d) }) : valueLabel("text.level", lv);
    const b = h("button", { type: "button", class: "btn sm jm-level", "data-act": "level", "data-field": "text.level" }, h("span", {}, label), inlineIcon("down", 12));
    b.onclick = () => {
      const r = b.getBoundingClientRect();
      openMenu(
        r.left,
        r.bottom + 4,
        LEVELS.map((l) => ({
          label: valueLabel("text.level", l),
          disabled: l === "summary" && !ctx.canAsk(),
          run: () => void pickLevel(l),
        })),
      );
    };
    const wrap = h("span", { class: "jm-level-wrap" }, b);
    const m = sourceMark({ field: "text.level", ctx, control: b });
    if (m) wrap.append(m);
    return wrap;
  };
  const pickLevel = async (l: (typeof LEVELS)[number]) => {
    const from = value(ctx.draft(), "text.level");
    change((d) => ({ ...setField(d, "text.level", l, "chose"), text: { ...d.text, keep: [], kinds: {} } }));
    if (l === "summary" && from !== "summary") {
      summarising = true;
      paint();
      try {
        await revise(ctx, { step: "text" }, "");
      } catch (e) {
        ctx.message((e as Error).message, "error");
      }
      summarising = false;
      change((d) => d);
    }
  };

  const paintCounters = (doc: ScriptDoc, cuts: ReviewCut[]) => {
    const d = ctx.draft();
    const on = cuts.filter((c) => c.enabled);
    const handKeys = new Set(d.text.cut);
    const handSec = doc.tokens.filter((k) => handKeys.has(k.key) && !k.cut).reduce((s, k) => s + Math.max(0, k.end - k.start), 0);
    const total = doc.tokens.length ? Math.max(...doc.tokens.map((k) => k.end)) - Math.min(...doc.tokens.map((k) => k.start)) : 0;
    const after = Math.max(0, total - reviewSavings(doc, on) - handSec);
    const fix = h("button", { type: "button", class: `btn sm${fixMode ? " on" : ""}`, "data-act": "fix-word", "aria-pressed": String(fixMode) }, inlineIcon("pencil", 13), t("journey.text.fix"));
    fix.onclick = () => {
      fixMode = !fixMode;
      paint();
    };
    counters.replaceChildren(
      h("span", { class: "jm-cut-count" }, tn("journey.text.cuts", on.length)),
      h("span", { class: "jm-length" }, `${fmtClock(total)} → ${fmtClock(after)}`),
      levelButton(),
      fix,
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
      const on = d.text.kinds[k] !== false;
      const sw = switchEl(on, (v) => change((x) => ({ ...x, text: { ...x.text, kinds: { ...x.text.kinds, [k]: v } } })), { label: t(`journey.kind.cut.${k}` as "journey.kind.cut.pausa") });
      const count = analysing && k !== "pausa" && !of.length ? spinner(12) : h("span", { class: "jm-kind-n" }, String(of.filter((c) => c.enabled).length));
      const chip = h("div", { class: "jm-kind", "data-act": "kind", "data-kind": k }, h("span", { class: "jm-dot", style: `background:${kindColor(k)}` }), h("span", {}, t(`journey.kind.cut.${k}` as "journey.kind.cut.pausa")), count, sw);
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
    kinds.replaceChildren(...chips);
  };

  const paintText = (doc: ScriptDoc, cuts: ReviewCut[]) => {
    const d = ctx.draft();
    if (summarising) {
      textHost.replaceChildren(h("div", { class: "jm-busy-line" }, spinner(14), t("journey.text.summarising")));
      view = null;
      return;
    }
    const marks = new Map<string, ScriptMark>();
    for (const c of cuts) if (c.enabled) for (const k of c.keys) marks.set(k, { look: "struck", color: kindColor(c.kind), id: c.id });
    for (const k of d.text.cut) if (!marks.has(k)) marks.set(k, { look: "struck", color: HAND, id: `hand:${k}` });
    const fixes = new Map(d.text.fixes);
    const shown: ScriptDoc = fixes.size ? { ...doc, tokens: doc.tokens.map((k) => (fixes.has(k.key) ? { ...k, text: fixes.get(k.key)! } : k)), blocks: doc.blocks.map((b) => ({ ...b, tokens: b.tokens.map((k) => (fixes.has(k.key) ? { ...k, text: fixes.get(k.key)! } : k)) })) } : doc;
    const names = new Map(ctx.store.project.assets.map((a) => [a.id, a.path.split(/[\\/]/).pop() ?? a.id]));
    const opts = {
      doc: shown,
      marks,
      asset: (id: string) => ({ name: names.get(id) ?? id }),
      onMark: (id: string) => {
        if (fixMode) return;
        if (id.startsWith("hand:")) {
          const keys = new Set(sentenceKeys(doc, id.slice(5)));
          keys.add(id.slice(5));
          change((x) => ({ ...x, text: { ...x.text, cut: x.text.cut.filter((k) => !keys.has(k)) } }));
        } else change((x) => ({ ...x, text: { ...x.text, keep: x.text.keep.includes(id) ? x.text.keep.filter((k) => k !== id) : [...x.text.keep, id] } }));
      },
      onWord: (key: string, ev: MouseEvent) => {
        if (fixMode) return fixWord(key, ev.target as HTMLElement);
        const keys = sentenceKeys(doc, key);
        change((x) => ({ ...x, text: { ...x.text, cut: [...x.text.cut, ...keys.filter((k) => !x.text.cut.includes(k))] } }));
      },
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

  const paintTranscribe = (): boolean => {
    const d = ctx.draft();
    const scripts = ctx.scripts();
    const start = ctx.start();
    const missing = d.request.material.filter((id) => {
      const m = start?.material.find((x) => x.id === id);
      return m && (m.type === "video" || m.type === "audio") && m.speech !== "no" && !scripts.has(id);
    });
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

  // The script follows the text once on entry (the plan's lines against what is cut now).
  change((d) => d);
  drops.push(
    ctx.onEvent((ev) => {
      if (ev.type === "transcript" || (ev as { type: string }).type === "journey-start") {
        void ctx.loadScripts().then(() => change((d) => d));
      }
    }),
  );
  return () => {
    for (const fn of drops) fn();
    view?.destroy();
  };
}

registerJourneyScreen({ id: "text", mount });
