/** S6. Narration: the text as it will be said, and the voice chosen by listening (docs/AI-JOURNEY.md 14). Nothing is generated here. */
import { setField, value, type JourneyDraft } from "../../../../../src/core/journey-draft.js";
import { beatStarts } from "../../../../../src/core/journey-draft.js";
import type { ScriptBeat } from "../../../../../src/core/journey.js";
import { speechSeconds } from "../../../../../src/core/tts-estimate.js";
import { getLocale, t, tn } from "../../../../../src/i18n/index.js";
import { api, type TtsVoiceListView, type TtsVoiceView } from "../../../api.js";
import { spinner } from "../../ai-busy.js";
import { h } from "../../dom.js";
import { icon, iconButton, inlineIcon } from "../../icons.js";
import { openMenu } from "../../menu.js";
import { player } from "../../player.js";
import { fmtClock } from "../../script-view.js";
import { askInput, revise } from "../ask.js";
import { chosenMark, seg } from "../controls.js";
import { registerJourneyScreen } from "../journey-mode.js";
import { sourceMark } from "../source-mark.js";
import { nextSpec } from "../step-footer.js";
import type { JourneyCtx } from "../types.js";

const TONES = ["neutral", "calm", "lively", "serious", "warm"] as const;
const MAX_LINE = 600;
const GROUPS = [
  ["recommended", "journey.narration.group.recommended"],
  ["own", "journey.narration.group.own"],
  ["premade", "journey.narration.group.premade"],
  ["library", "journey.narration.group.library"],
] as const;

/** The narrated lines and their texts (14, "Data in"). */
export function narratedLines(d: JourneyDraft): { beat: ScriptBeat; text: string; tone?: string; start: number }[] {
  const s = d.script;
  if (!s) return [];
  const starts = beatStarts(s);
  return s.beats
    .map((b, i) => ({ b, i }))
    .filter(({ b }) => b.uses.includes("narration") && !!(b.says || d.narration.lines[b.id]?.text))
    .map(({ b, i }) => {
      const l = d.narration.lines[b.id];
      return { beat: b, text: l?.text ?? b.says ?? "", ...(l?.tone ? { tone: l.tone } : {}), start: starts[i] };
    });
}

/**
 * A shot gets a narrated line, or its text changes. A shot with speech of the recording keeps its
 * words (`says`, tied to the Text step): only the narration's own text is written there.
 */
export function narrate(d: JourneyDraft, id: string, text: string): JourneyDraft {
  const s = d.script;
  const b = s?.beats.find((x) => x.id === id);
  if (!s || !b || !text) return d;
  const beat: ScriptBeat = { ...b, uses: b.uses.includes("narration") ? b.uses : [...b.uses, "narration"], ...(b.words ? {} : { says: text }) };
  return { ...d, script: { ...s, beats: s.beats.map((x) => (x.id === id ? beat : x)) }, narration: { lines: { ...d.narration.lines, [id]: { ...d.narration.lines[id], text } } } };
}

/** Takes a shot's narrated line out. */
export function unnarrate(d: JourneyDraft, id: string): JourneyDraft {
  const s = d.script;
  if (!s) return d;
  const { [id]: _gone, ...lines } = d.narration.lines;
  return {
    ...d,
    script: {
      ...s,
      beats: s.beats.map((b) => {
        if (b.id !== id) return b;
        const { says, ...rest } = b;
        return { ...rest, ...(b.words && says ? { says } : {}), uses: b.uses.filter((u) => u !== "narration") };
      }),
    },
    narration: { lines },
  };
}

function mount(host: { main: HTMLElement; side: HTMLElement }, ctx: JourneyCtx): () => void {
  const { main, side } = host;
  let closed = false;
  let list: TtsVoiceListView | null = null;
  let listError: string | null = null;
  let filter = "all";
  let editing: string | null = null;
  let estimate: { credits: number } | null = null;
  let estTimer = 0;
  const head = h("div", { class: "jm-step-head" });
  const lines = h("div", { class: "jm-lines" });
  const adds = h("div", { class: "jm-sec" });
  let adding: string | null = null;
  let writing = false;
  main.append(head, lines, adds, askInput({ placeholder: t("journey.narration.ask"), where: { step: "narration" }, ctx }));
  const voiceSide = h("div", { class: "jm-voices" });
  const settings = h("div", { class: "jm-controls" });
  side.append(voiceSide, settings);

  const speed = () => Number(value(ctx.draft(), "narration.speed") ?? "1") || 1;
  const model = () => (value(ctx.draft(), "narration.model") === "fast" ? "fast" : "expressive");

  const loadVoices = async (fresh = false) => {
    listError = null;
    try {
      list = await api.ttsVoices(fresh);
    } catch (e) {
      listError = (e as Error).message;
    }
    if (!closed) paint();
  };

  const loadEstimate = () => {
    clearTimeout(estTimer);
    estTimer = window.setTimeout(() => {
      const text = narratedLines(ctx.draft()).map((l) => l.text).join("\n");
      if (!text || !list?.hasKey) return;
      void api.ttsEstimate(text, model(), speed()).then((r) => {
        estimate = r;
        if (!closed) paintSide();
      }, () => {});
    }, 500);
  };

  const setLine = (id: string, patch: { text?: string; tone?: string | undefined }) => {
    ctx.update((d) => {
      const cur = d.narration.lines[id] ?? { text: d.script?.beats.find((b) => b.id === id)?.says ?? "" };
      const next = { ...cur, ...patch };
      if (!next.tone) delete next.tone;
      return { ...d, narration: { lines: { ...d.narration.lines, [id]: next } } };
    }, `line-${id}`);
  };

  const lineRow = (l: ReturnType<typeof narratedLines>[number], n: number): HTMLElement => {
    const b = l.beat;
    const say = speechSeconds(l.text, speed());
    const long = say > b.seconds + 0.05;
    const tone = h("button", { type: "button", class: `jm-chip sm${l.tone ? "" : " dim"}`, "data-act": "tone", "data-beat": b.id, ...(model() === "fast" ? { "data-tip": t("journey.narration.toneFast") } : {}) }, l.tone ? t(`journey.tone.${l.tone}` as "journey.tone.calm") : t("journey.tone.none"));
    tone.onclick = (e) => {
      e.stopPropagation();
      const r = tone.getBoundingClientRect();
      openMenu(r.left, r.bottom + 4, [
        ...TONES.map((x) => ({ label: t(`journey.tone.${x}` as "journey.tone.calm"), ...(l.tone === x ? { icon: "check" } : {}), run: () => (setLine(b.id, { tone: x }), paint()) })),
        { label: t("journey.tone.none"), run: () => (setLine(b.id, { tone: undefined }), paint()) },
      ]);
    };
    const fit = h("button", { type: "button", class: `jm-fit${long ? " warn" : ""}`, "data-act": "fit", "data-beat": b.id, ...(long ? { "data-tip": t("journey.narration.tooLong") } : {}) }, t("journey.narration.fit", { say: Math.round(say * 10) / 10, of: Math.round(b.seconds * 10) / 10 }));
    fit.onclick = (e) => {
      e.stopPropagation();
      if (!long) return;
      const to = Math.ceil(say * 2) / 2;
      ctx.update((d) => {
        const s = d.script!;
        const beats = s.beats.map((x) => (x.id === b.id ? { ...x, seconds: to } : x));
        return { ...d, script: { ...s, beats, seconds: s.layout === "sequence" ? Math.round(beats.reduce((a, x) => a + x.seconds, 0) * 10) / 10 : s.seconds } };
      });
      paint();
    };
    let text: HTMLElement;
    if (editing === b.id) {
      const ta = h("textarea", { class: "jm-line-edit", maxlength: String(MAX_LINE), rows: "3", "aria-label": t("journey.narration.edit") }) as HTMLTextAreaElement;
      ta.value = l.text;
      const done = (save: boolean) => {
        if (editing !== b.id) return;
        editing = null;
        if (save && ta.value.trim() && ta.value.trim() !== l.text) setLine(b.id, { text: ta.value.trim().slice(0, MAX_LINE) });
        paint();
      };
      ta.onkeydown = (e) => {
        e.stopPropagation();
        if (e.key === "Escape") done(false);
        else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) done(true);
      };
      ta.onblur = () => done(true);
      requestAnimationFrame(() => ta.focus());
      text = ta;
    } else {
      text = h("div", { class: "jm-line-text" }, l.text);
    }
    const pencil = h("button", { type: "button", class: "ib sm flat", "aria-label": t("journey.narration.edit"), "data-tip": t("journey.narration.edit") });
    pencil.innerHTML = icon("pencil", 13);
    const rm = iconButton("close", t("journey.narration.removeLine"), () => {
      ctx.update((d) => unnarrate(d, b.id));
      paint();
    }, { cls: "sm flat", data: { act: "line-remove", beat: b.id } });
    const row = h("div", { class: "jm-nline", "data-act": "line", "data-beat": b.id }, h("span", { class: "jm-num" }, String(n)), h("span", { class: "jm-muted" }, fmtClock(l.start)), tone, text, fit, pencil, rm);
    const edit = () => {
      if (editing === b.id) return;
      editing = b.id;
      paint();
    };
    text.onclick = edit;
    pencil.onclick = edit;
    return row;
  };

  /** The shots with no narrated line: a click opens the box to write one. */
  const paintAdds = () => {
    const d = ctx.draft();
    const s = d.script;
    const told = new Set(narratedLines(d).map((l) => l.beat.id));
    const free = (s?.beats ?? []).filter((b) => !told.has(b.id));
    adds.hidden = !free.length;
    if (!s || !free.length) return adds.replaceChildren();
    // Being written: the box is left alone.
    if (adding && free.some((b) => b.id === adding) && adds.querySelector("[data-act=narrate-text]")) return;
    const starts = beatStarts(s);
    const els: HTMLElement[] = [];
    const title = h("div", { class: "jm-card-head" }, h("span", { class: "jm-small-caps" }, t("journey.narration.add")));
    if (ctx.start()?.assistant) {
      const write = h("button", { type: "button", class: "btn sm", "data-act": "narration-write", "data-tip": t("journey.narration.writeTip"), disabled: writing || !ctx.canAsk() }, writing ? spinner(13) : inlineIcon("sparkle", 13), t("journey.narration.write"));
      write.onclick = async () => {
        writing = true;
        paintAdds();
        try {
          await revise(ctx, { step: "narration" }, t("journey.narration.writeAsk"));
        } catch (e) {
          ctx.message((e as Error).message, "error");
        }
        writing = false;
        if (!closed) paint();
      };
      title.append(h("span", { class: "jm-gap" }), write);
    }
    els.push(title);
    for (const b of free) {
      const i = s.beats.indexOf(b);
      if (adding === b.id) {
        const ta = h("textarea", { class: "jm-input", maxlength: String(MAX_LINE), rows: "3", "data-act": "narrate-text", "data-beat": b.id, placeholder: t("journey.narration.addPlaceholder"), "aria-label": t("journey.narration.addPlaceholder") }) as HTMLTextAreaElement;
        const close = () => {
          adding = null;
          adds.replaceChildren();
        };
        const save = () => {
          const text = ta.value.trim();
          close();
          if (text) ctx.update((x) => narrate(x, b.id, text));
          paint();
        };
        const ok = h("button", { type: "button", class: "btn sm jm-choose", "data-act": "narrate-save" }, inlineIcon("check", 13), t("journey.narration.addSave"));
        ok.onclick = save;
        const no = h("button", { type: "button", class: "btn sm flat" }, t("common.cancel"));
        no.onclick = () => (close(), paint());
        ta.onkeydown = (e) => {
          e.stopPropagation();
          if (e.key === "Escape") no.click();
          else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) save();
        };
        requestAnimationFrame(() => ta.focus());
        els.push(h("div", { class: "jm-nadd open" }, h("div", { class: "jm-card-head" }, h("span", { class: "jm-num" }, String(i + 1)), h("b", {}, b.title)), ta, h("div", { class: "jm-row" }, ok, no)));
        continue;
      }
      const row = h("button", { type: "button", class: "jm-nadd", "data-act": "narrate-add", "data-beat": b.id }, inlineIcon("plus", 14), h("span", { class: "jm-num" }, String(i + 1)), h("span", { class: "jm-muted" }, fmtClock(starts[i])), h("span", { class: "jm-nadd-t" }, b.title), h("span", { class: "jm-muted" }, `${Math.round(b.seconds * 10) / 10} s`));
      row.onclick = () => {
        adding = b.id;
        adds.replaceChildren();
        paintAdds();
      };
      els.push(row);
    }
    adds.replaceChildren(...els);
  };

  const voiceRow = (v: TtsVoiceView): HTMLElement => {
    const d = ctx.draft();
    const chosen = value(d, "narration.voice") === v.id;
    const play = h("button", { type: "button", class: "ib sm", "data-act": "voice-play", "data-voice": v.id, "aria-label": t("journey.narration.listen"), disabled: !v.hasSample });
    play.innerHTML = icon(player.playing(`tts:${v.id}`) ? "pause" : "play", 13);
    play.onclick = (e) => {
      e.stopPropagation();
      player.toggle(`tts:${v.id}`, api.ttsSampleUrl(v.id), v.name);
    };
    const meta = [v.gender, v.accent].filter(Boolean).join(" · ");
    const row = h(
      "div",
      { class: `jm-voice${chosen ? " on" : ""}${v.usable ? "" : " locked"}`, "data-act": "voice", "data-voice": v.id, role: "button", tabindex: "0", ...(v.usable ? {} : { "data-tip": t("journey.narration.paidOnly"), "aria-disabled": "true" }) },
      play,
      h("span", { class: "jm-voice-name" }, v.name),
      h("span", { class: "jm-muted" }, meta),
      ...(v.usable ? [chosenMark(chosen, "voice-choose")] : [inlineIcon("lock", 12)]),
    );
    if (chosen) {
      const m = sourceMark({ field: "narration.voice", ctx, size: 12 });
      if (m) row.append(m);
    }
    row.onclick = () => {
      if (!v.usable || chosen) return;
      ctx.update((x) => setField(x, "narration.voice", v.id, "chose"));
      paint();
    };
    return row;
  };

  const paintSide = () => {
    if (listError) {
      const retry = h("button", { type: "button", class: "btn sm", "data-act": "voices-retry" }, t("journey.retry"));
      retry.onclick = () => void loadVoices(true);
      voiceSide.replaceChildren(h("div", { class: "jm-error" }, inlineIcon("warning", 14), h("span", {}, listError)), retry);
      return;
    }
    if (!list) {
      voiceSide.replaceChildren(h("div", { class: "jm-busy-line" }, spinner(14)));
      return;
    }
    if (!list.hasKey) {
      const add = h("button", { type: "button", class: "btn", "data-act": "add-key" }, t("journey.narration.addKey"));
      add.onclick = () => ctx.openSettings("transcricao");
      voiceSide.replaceChildren(h("div", { class: "jm-nokey" }, h("b", {}, t("journey.narration.noKey")), add));
      return;
    }
    const now = list.voices.find((v) => v.id === value(ctx.draft(), "narration.voice"));
    const els: HTMLElement[] = [h("div", { class: "jm-card-head jm-voice-now", "data-act": "voice-now" }, h("span", { class: "jm-small-caps" }, t("journey.narration.voice")), h("b", {}, now?.name ?? t("journey.narration.pickVoice")))];
    const a = list.account;
    if (a && a.plan !== "unknown") els.push(h("span", { class: `jm-badge ${a.plan === "paid" ? "ok" : ""}` }, t(`journey.narration.plan.${a.plan}` as "journey.narration.plan.paid")));
    if (a && a.used !== null && a.limit) {
      const credits = estimate?.credits ?? 0;
      const over = credits > a.limit - a.used;
      const tip = t(over ? "journey.narration.creditsShort" : "journey.narration.credits", { used: a.used, limit: a.limit, credits });
      els.push(
        h(
          "div",
          { class: "jm-meter", "data-tip": tip },
          h("span", { class: "jm-meter-used", style: `width:${Math.min(100, (a.used / a.limit) * 100)}%` }),
          h("span", { class: `jm-meter-new${over ? " over" : ""}`, style: `width:${Math.min(100 - Math.min(100, (a.used / a.limit) * 100), (credits / a.limit) * 100)}%` }),
        ),
      );
    }
    // Filter (7): the most frequent uses, else by gender.
    const uses = new Map<string, number>();
    for (const v of list.voices) if (v.use) uses.set(v.use, (uses.get(v.use) ?? 0) + 1);
    const opts = uses.size ? [...uses.entries()].sort((x, y) => y[1] - x[1]).slice(0, 4).map(([u]) => ({ value: `use:${u}`, label: u })) : [
      { value: "g:female", label: t("journey.narration.female") },
      { value: "g:male", label: t("journey.narration.male") },
    ];
    els.push(seg([{ value: "all", label: t("journey.narration.all") }, ...opts], filter, (v) => ((filter = v), paintSide()), { act: "voice-filter" }));
    const pass = (v: TtsVoiceView) => filter === "all" || (filter.startsWith("use:") ? v.use === filter.slice(4) : v.gender === filter.slice(2));
    const rec = new Set(list.recommended ?? []);
    const seen = new Set<string>();
    for (const [g, label] of GROUPS) {
      const vs = list.voices.filter((v) => (g === "recommended" ? rec.has(v.id) : v.category === g && !rec.has(v.id))).filter(pass);
      if (!vs.length) continue;
      els.push(h("div", { class: "jm-group-title" }, t(label)));
      for (const v of vs) if (!seen.has(v.id)) (seen.add(v.id), els.push(voiceRow(v)));
    }
    voiceSide.replaceChildren(...els);
  };

  const paint = () => {
    const d = ctx.draft();
    const ls = narratedLines(d);
    const total = ls.reduce((s, l) => s + speechSeconds(l.text, speed()), 0);
    head.replaceChildren(h("h1", { class: "jm-h1" }, t("journey.narration.title")), h("span", { class: "jm-muted" }, `${tn("journey.narration.lines", ls.length)} · ${fmtClock(total)}`));
    lines.replaceChildren(...(ls.length ? ls.map((l, i) => lineRow(l, i + 1)) : []));
    paintAdds();
    paintSide();
    const sp = value(d, "narration.speed") ?? "1.00";
    const speeds = ["0.90", "1.00", "1.10"];
    if (!speeds.includes(sp)) speeds.push(sp);
    const row = (label: string, field: string, control: HTMLElement) => {
      const r = h("div", { class: "jm-row", "data-field": field }, h("span", { class: "jm-row-label" }, label), control);
      const m = sourceMark({ field, ctx, control });
      if (m) r.append(m);
      return r;
    };
    settings.replaceChildren(
      row(
        t("journey.narration.reading"),
        "narration.model",
        seg(
          [
            { value: "expressive", label: t("journey.value.narration.model.expressive"), tip: t("journey.narration.expressiveTip") },
            { value: "fast", label: t("journey.value.narration.model.fast"), tip: t("journey.narration.fastTip") },
          ],
          model(),
          (v) => (ctx.update((x) => setField(x, "narration.model", v, "chose")), paint()),
          { act: "model" },
        ),
      ),
      row(t("journey.narration.speed"), "narration.speed", seg(speeds.map((v) => ({ value: v, label: `${Number(v).toLocaleString(getLocale(), { minimumFractionDigits: v.endsWith("0") ? 1 : 2 })}×` })), sp, (v) => (ctx.update((x) => setField(x, "narration.speed", v, "chose")), paint()), { act: "speed" })),
    );
    const voice = value(d, "narration.voice");
    const usable = !!list?.voices.some((v) => v.id === voice && v.usable);
    const why = !list?.hasKey ? t("journey.narration.noKey") : !usable ? t("journey.narration.noVoice") : undefined;
    ctx.setFooter({
      remove: {
        label: t("journey.remove.narration"),
        tip: t("journey.remove.tip"),
        onClick: () => {
          ctx.update((x) => (x.script ? { ...x, script: { ...x.script, beats: x.script.beats.map((b) => (b.uses.includes("narration") ? { ...b, uses: b.uses.filter((u) => u !== "narration") } : b)) } } : x));
          ctx.removeStep("narration");
          ctx.next();
        },
      },
      next: { ...nextSpec(ctx), ...(why ? { disabled: true, tip: why } : {}) },
    });
    loadEstimate();
  };

  void loadVoices();
  paint();
  const offPlayer = player.on(() => {
    if (!closed) paintSide();
  });
  const offEv = ctx.onEvent((ev) => {
    if ((ev as { type: string }).type === "journey-draft" && !editing) paint();
    if ((ev as { type: string }).type === "journey-start") paintAdds();
    if ((ev as { type: string }).type === "settings") void loadVoices(true);
  });
  // Settings closing brings the voices again (the key may be new).
  const onFocus = () => void loadVoices();
  window.addEventListener("chriscut:settings-closed", onFocus);
  return () => {
    closed = true;
    clearTimeout(estTimer);
    offPlayer();
    offEv();
    window.removeEventListener("chriscut:settings-closed", onFocus);
    player.stop();
  };
}

registerJourneyScreen({ id: "narration", mount });
