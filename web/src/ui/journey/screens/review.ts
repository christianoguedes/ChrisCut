/** S10. Review: what was done, on the real result, with a way back to any decision (docs/AI-JOURNEY.md 18). */
import type { AutoEditRun } from "../../../../../src/core/auto-edit.js";
import { contentKey } from "../../../../../src/core/content-key.js";
import { beatStarts, leftOut, stations, value, type JourneyDraft } from "../../../../../src/core/journey-draft.js";
import { fieldDef, stretchSpan, type DirectorScript, type StepId, type Stretch } from "../../../../../src/core/journey.js";
import { resolveTimeline } from "../../../../../src/core/timeline.js";
import { t, tn } from "../../../../../src/i18n/index.js";
import { api } from "../../../api.js";
import { spinner } from "../../ai-busy.js";
import { h } from "../../dom.js";
import { iconButton, inlineIcon } from "../../icons.js";
import { markdown } from "../../markdown.js";
import { memoryTags } from "../../memory-tags.js";
import { fmtClock } from "../../script-view.js";
import { registerJourneyScreen } from "../journey-mode.js";
import { valueLabel } from "../source-mark.js";
import type { JourneyCtx } from "../types.js";
import { typeTag } from "./script.js";

const STEP_ICON: Record<StepId, string> = { text: "textLines", framing: "video", narration: "audio", music: "audio", captions: "textLines" };

/** The decided values of a step, as labels ("19 cuts · Summary · up to 60 s"). */
function stepValues(step: StepId, fields: Map<string, string>, cuts?: number): string {
  const v = (f: string) => fields.get(f);
  const lab = (f: string) => valueLabel(f, v(f));
  switch (step) {
    case "text":
      return [cuts !== undefined ? tn("journey.text.cuts", cuts) : "", lab("text.level"), v("duration") ? lab("duration") : ""].filter(Boolean).join(" · ");
    case "framing":
      return [lab("framing.follow"), lab("framing.framing")].filter(Boolean).join(" · ");
    case "narration":
      return [lab("narration.model"), v("narration.speed") ? `${Number(v("narration.speed"))}×` : ""].filter(Boolean).join(" · ");
    case "music":
      return [lab("music.mood"), lab("music.level"), v("music.duck") === "yes" ? t("journey.whole.ducked") : ""].filter(Boolean).join(", ");
    case "captions":
      return [lab("captions.what"), v("captions.lines") ? lab("captions.lines") : "", v("captions.language") && v("captions.language") !== "spoken" ? v("captions.language")! : ""].filter(Boolean).join(" · ");
  }
}

function mount(host: { main: HTMLElement; side: HTMLElement }, ctx: JourneyCtx): () => void {
  const { main, side } = host;
  const old: Stretch | null = ctx.stretch();
  const readOnly = !!old;
  let stretch: Stretch | null = old;
  let run: AutoEditRun | null = null;
  let working = false;
  let closed = false;
  const tiles = h("div", { class: "jm-tiles" });
  const warn = h("div", { class: "jm-notes" });
  const linesEl = h("div", { class: "jm-review-lines" });
  const blocks = h("div", { class: "jm-blocks" });
  const mems = h("div", { class: "jm-mems" });
  const left = h("div", { class: "jm-adds" });
  main.append(h("h1", { class: "jm-h1" }, readOnly ? t("journey.review.stretch", { n: old!.n }) : t("journey.review.title")), tiles, warn, linesEl, blocks, mems, left);
  const preview = h("div", { class: "jm-preview" });
  const watchHost = h("div", { class: "jm-watch" });
  const refineHost = h("div", { class: "jm-chips" });
  const adjust = h("div", { class: "jm-adjust" });
  side.append(preview, watchHost, h("div", { class: "jm-gap" }), refineHost, adjust);
  ctx.showPreview(preview);

  const d = (): JourneyDraft => ctx.draft();
  const script = (): DirectorScript | null => (readOnly ? old!.review.script : d().script);
  const fields = (): Map<string, string> => new Map(readOnly ? old!.review.fields.map((f) => [f.id, f.final]) : Object.entries(d().fields).map(([id, f]) => [id, f.final]));
  const stepsOn = (): StepId[] => (readOnly ? old!.review.steps.filter((s) => s.on).map((s) => s.id) : (d().plan?.steps ?? []).filter((s) => s.applicable && value(d(), `${s.id}.on`) === "yes").map((s) => s.id));
  const mismatch = () => stretch?.review.mismatch ?? [];

  const span = () => {
    if (!stretch) return null;
    const tl = resolveTimeline(ctx.store.project, ctx.sources(), { skipMissing: true });
    return stretchSpan(stretch, tl.clips.map((c) => ({ id: c.clip.id, start: c.start, end: c.end })));
  };

  const reopen = (screen: "script" | StepId, beat?: string) => {
    if (readOnly) return;
    ctx.reopen(screen, beat);
  };

  const paintTiles = () => {
    const st = stretch?.review.stats;
    const s = script();
    const out: HTMLElement[] = [];
    if (st) {
      if (st.from && Math.abs(st.from - st.to) > 0.5) out.push(h("div", { class: "jm-tile" }, h("b", {}, `${fmtClock(st.from)} → ${fmtClock(st.to)}`), h("span", {}, t("journey.review.length"))));
      else out.push(h("div", { class: "jm-tile" }, h("b", {}, fmtClock(st.to)), h("span", {}, t("journey.review.length"))));
      if (st.aspect) out.push(h("div", { class: "jm-tile" }, h("b", {}, st.aspect), h("span", {}, t("journey.review.format"))));
      if (st.beats) out.push(h("div", { class: "jm-tile" }, h("b", {}, String(st.beats)), h("span", {}, tn("journey.review.beats", st.beats))));
      if (st.animations) out.push(h("div", { class: "jm-tile" }, h("b", {}, String(st.animations)), h("span", {}, tn("journey.review.animations", st.animations))));
    } else if (s) out.push(h("div", { class: "jm-tile" }, h("b", {}, fmtClock(s.seconds)), h("span", {}, t("journey.review.length"))));
    const report = run?.report ?? stretch?.review.report;
    if (report) {
      const b = iconButton("info", t("journey.review.report"), () => {
        const pop = h("div", { class: "jm-pop jm-report" });
        pop.innerHTML = markdown(report);
        const close = () => (pop.remove(), document.removeEventListener("pointerdown", away, true));
        const away = (e: Event) => {
          if (!pop.contains(e.target as Node)) close();
        };
        document.body.append(pop);
        const r = b.getBoundingClientRect();
        Object.assign(pop.style, { position: "fixed", top: `${r.bottom + 4}px`, right: `${Math.max(8, window.innerWidth - r.right)}px` });
        setTimeout(() => document.addEventListener("pointerdown", away, true));
      }, { cls: "sm flat", data: { act: "report" } });
      out.push(h("span", { class: "jm-gap" }), b);
    }
    tiles.replaceChildren(...out);
  };

  const paintWarn = () => {
    const els: HTMLElement[] = [];
    if (d().build?.basic && !readOnly) {
      const c = h("button", { type: "button", class: "btn sm", "data-act": "connect" }, t("journey.connect"));
      c.onclick = () => ctx.openSettings("assistentes");
      els.push(h("div", { class: "jm-bar warn" }, inlineIcon("warning", 14), h("span", {}, t("journey.review.basic")), c));
    }
    for (const m of stretch?.review.stillValid ?? []) {
      const keep = h("button", { type: "button", class: "btn sm", "data-act": "memory-keep", "data-memory": m.id }, t("journey.review.keepMemory"));
      keep.onclick = async () => {
        await api.journeyKeepMemory(m.id).catch(() => {});
        if (stretch) stretch = { ...stretch, review: { ...stretch.review, stillValid: (stretch.review.stillValid ?? []).filter((x) => x.id !== m.id) } };
        paintWarn();
      };
      const forget = h("button", { type: "button", class: "btn sm", "data-act": "memory-drop", "data-memory": m.id }, t("journey.review.forgetMemory"));
      forget.onclick = async () => {
        await api.memoryUndo(m.id).catch(() => {});
        if (stretch) stretch = { ...stretch, review: { ...stretch.review, stillValid: (stretch.review.stillValid ?? []).filter((x) => x.id !== m.id) } };
        paintWarn();
      };
      els.push(h("div", { class: "jm-bar" }, inlineIcon("bookmark", 14), h("span", {}, t("journey.review.stillValid", { text: m.text })), keep, forget));
    }
    warn.replaceChildren(...els);
  };

  const fix = (field: string, wanted: string) => {
    const msg = field === "script.order" ? t("journey.review.fixOrder", { wanted }) : t("journey.review.fixMessage", { field: t(`journey.field.${field}` as "journey.field.captions.lines"), wanted: valueLabel(field, wanted) });
    void send(msg, "fix");
  };

  const paintLines = () => {
    const s = script();
    if (!s) return linesEl.replaceChildren();
    const starts = beatStarts(s);
    const order = mismatch().find((m) => m.field === "script.order");
    const els: HTMLElement[] = [];
    if (order) {
      const f = h("button", { type: "button", class: "btn sm", "data-act": "mismatch-fix", "data-field": "script.order" }, t("journey.review.fix"));
      f.onclick = () => fix("script.order", order.wanted);
      els.push(h("div", { class: "jm-mismatch" }, h("span", { "data-tip": t("journey.review.orderMismatch", { got: order.got }) }, inlineIcon("warning", 14)), h("span", {}, t("journey.review.orderMismatch", { got: order.got })), ...(readOnly ? [] : [f])));
    }
    s.beats.forEach((b, i) => {
      const row = h("div", { class: "jm-rline", "data-beat": b.id }, h("span", { class: "jm-num" }, String(i + 1)), h("span", { class: "jm-muted" }, fmtClock(starts[i])), typeTag(b), h("b", {}, b.title), h("span", { class: "jm-screen" }, b.screen ?? ""), inlineIcon("check", 13));
      if (!readOnly) row.append(iconButton("pencil", t("journey.review.change"), () => reopen("script", b.id), { cls: "sm flat", data: { act: "line-edit", beat: b.id } }));
      els.push(row);
    });
    linesEl.replaceChildren(...els);
  };

  const paintBlocks = () => {
    const f = fields();
    const mm = new Map(mismatch().map((m) => [m.field, m]));
    const els: HTMLElement[] = [];
    const block = (id: string, icon: string, name: string, values: string, fieldsOf: string[], open: () => void, extra: HTMLElement[] = []) => {
      const miss = fieldsOf.map((x) => mm.get(x)).find(Boolean);
      const el = h(
        readOnly ? "div" : "button",
        { ...(readOnly ? {} : { type: "button" }), class: `jm-done${miss ? " warn" : ""}`, "data-act": "done-block", ...(id.includes(".") ? { "data-field": id } : { "data-step": id }) },
        inlineIcon(icon, 14),
        h("span", { class: "jm-small-caps" }, name),
        h("span", { class: "jm-done-v" }, values),
        ...(miss ? [h("span", { "data-tip": t("journey.review.mismatch", { wanted: valueLabel(miss.field, miss.wanted), got: valueLabel(miss.field, miss.got) }) }, inlineIcon("warning", 13))] : []),
      );
      if (!readOnly) el.onclick = open;
      const wrap = h("div", { class: "jm-done-wrap" }, el);
      if (miss && !readOnly) {
        const fx = h("button", { type: "button", class: "btn sm", "data-act": "mismatch-fix", "data-field": miss.field }, t("journey.review.fix"));
        fx.onclick = () => fix(miss.field, miss.wanted);
        wrap.append(fx);
      }
      wrap.append(...extra);
      els.push(wrap);
    };
    const cuts = readOnly ? undefined : d().text.cut.length || undefined;
    for (const step of stepsOn()) {
      const extra: HTMLElement[] = [];
      if (step === "captions") extra.push(iconButton("textLines", t("journey.review.lines"), () => ctx.openText({ tab: "captions" }), { cls: "sm flat", data: { act: "captions-lines" } }));
      block(step, STEP_ICON[step], t(`journey.step.${step}` as "journey.step.text"), stepValues(step, f, cuts), [...f.keys()].filter((x) => x.startsWith(`${step}.`)), () => reopen(step), extra);
    }
    for (const [id, icon] of [["animations.on", "motion"], ["broll.on", "image"], ["voice.improve", "audio"], ["sounds.on", "audio"], ["cuts.pace", "film"]] as const) {
      const v = f.get(id);
      if (v === undefined || !fieldDef(id)) continue;
      const shown = id === "animations.on" && v === "yes" && f.get("animations.style") ? f.get("animations.style")! : valueLabel(id, v);
      block(id, icon, t(`journey.whole.${id === "animations.on" ? "animations" : id === "broll.on" ? "broll" : id === "voice.improve" ? "voice" : id === "sounds.on" ? "sounds" : "pace"}` as "journey.whole.cuts"), shown, [id], () => reopen("script"));
    }
    blocks.replaceChildren(...els);
    mems.replaceChildren(...(run?.memories?.length ? [memoryTags(run.memories, () => ctx.openSettings("memorias"), { label: true })] : []));
    left.replaceChildren(
      ...(readOnly
        ? []
        : leftOut(d())
            .filter((l) => l.applicable)
            .map((l) => {
              const c = h("button", { type: "button", class: "jm-chip dashed", "data-act": "left-out", "data-step": l.id }, inlineIcon("plus", 12), t(`journey.step.${l.id}` as "journey.step.text"));
              c.onclick = () => {
                ctx.addStep(l.id);
              };
              return c;
            })),
    );
    blocks.classList.toggle("dim", working);
  };

  // ------------------------------------------------------------ watch (10)
  let stopWatch: (() => void) | null = null;
  const paintWatch = () => {
    const sp = span();
    const len = sp ? sp.end - sp.start : (stretch?.review.stats.to ?? 0);
    const playing = !!stopWatch && ctx.playback.playing();
    const b = h("button", { type: "button", class: "btn", "data-act": "watch" }, inlineIcon(playing ? "pause" : "play", 14), h("span", {}, t("journey.review.watch")), h("span", { class: "jm-muted" }, ` · ${fmtClock(len)}`));
    b.onclick = () => {
      if (stopWatch && ctx.playback.playing()) {
        ctx.playback.pause();
        stopWatch();
        stopWatch = null;
        paintWatch();
        return;
      }
      const s = span();
      ctx.playback.seek(s?.start ?? 0);
      ctx.playback.play();
      const end = s?.end ?? Infinity;
      stopWatch?.();
      const off = ctx.playback.onTime((tt) => {
        if (tt >= end - 0.02) {
          ctx.playback.pause();
          off();
          stopWatch = null;
          paintWatch();
        }
      });
      stopWatch = off;
      paintWatch();
    };
    watchHost.replaceChildren(b);
  };

  // ------------------------------------------------------------ adjust (11)
  const send = async (text: string, refine: string) => {
    if (working) return;
    working = true;
    paintAdjust();
    paintBlocks();
    try {
      await ctx.chat.send(text, { refine });
    } catch (e) {
      ctx.message((e as Error).message, "error");
      working = false;
      paintAdjust();
      paintBlocks();
    }
  };
  const paintAdjust = () => {
    if (readOnly) {
      adjust.replaceChildren();
      refineHost.replaceChildren();
      return;
    }
    refineHost.replaceChildren(
      ...(run?.refinements ?? []).slice(0, 4).map((r) => {
        const c = h("button", { type: "button", class: "jm-chip", "data-act": "refine", "data-tip": r.message, disabled: working }, r.label);
        c.onclick = () => void send(r.message, r.label);
        return c;
      }),
    );
    const input = h("input", { type: "text", "data-act": "adjust-input", maxlength: "500", placeholder: t("journey.review.ask"), "aria-label": t("journey.review.ask"), disabled: working || d().build?.basic === true }) as HTMLInputElement;
    const go = h("button", { type: "submit", class: "ib sm flat", "aria-label": t("journey.ask.send") }, working ? spinner(14) : inlineIcon("send", 15));
    const form = h("form", { class: "jm-ask" }, inlineIcon("sparkle", 14), input, go);
    form.onsubmit = (e) => {
      e.preventDefault();
      const v = input.value.trim();
      if (v) void send(v, v.slice(0, 40));
    };
    input.onkeydown = (e) => e.stopPropagation();
    adjust.replaceChildren(form);
  };

  const footer = () => {
    if (readOnly) {
      const redo = h("button", { type: "button", class: "btn", "data-act": "stretch-redo" }, inlineIcon("refresh", 13), t("journey.stretch.redo"));
      redo.onclick = () => ctx.redoStretch(old!);
      const extra = h("div", { class: "jm-foot-row" }, redo);
      void api.autoEdit().then((r) => {
        if (closed || !r.run || r.run.id !== old!.run || r.run.undone) return;
        const undo = h("button", { type: "button", class: "btn", "data-act": "undo-all" }, inlineIcon("undo", 13), t("journey.undoAll"));
        undo.onclick = () => void undoAll();
        extra.prepend(undo);
      }, () => {});
      ctx.setFooter({ back: null, extra, next: { label: t("journey.review.open"), act: "open-timeline", build: true, onClick: () => ctx.leave("timeline") } });
      return;
    }
    const undo = h("button", { type: "button", class: "btn", "data-act": "undo-all" }, inlineIcon("undo", 13), t("journey.undoAll"));
    undo.onclick = () => void undoAll();
    const redo = h("button", { type: "button", class: "btn", "data-act": "redo-script" }, inlineIcon("textLines", 13), t("journey.review.redo"));
    redo.onclick = () => reopen("script");
    ctx.setFooter({ back: null, extra: h("div", { class: "jm-foot-row" }, undo, redo), count: "", next: { label: t("journey.review.open"), act: "open-timeline", build: true, onClick: () => ctx.leave("timeline") } });
  };

  const undoAll = async () => {
    const b = d().build;
    if (b?.builtKey && contentKey(ctx.store.project) !== b.builtKey && !window.confirm(t("journey.undoAll.confirm"))) return;
    try {
      await api.autoEditUndo();
    } catch (e) {
      ctx.message((e as Error).message, "error");
      return;
    }
    if (readOnly) {
      ctx.leave("keep");
      ctx.message(t("journey.undone.stretch"), "info");
      return;
    }
    ctx.update((x) => {
      const { build: _b, ...rest } = x;
      return rest as JourneyDraft;
    });
    const st = stations(d());
    ctx.go(st[st.length - 2] ?? "script");
    ctx.message(t("journey.undone"), "info");
  };

  const paint = () => {
    if (closed) return;
    paintTiles();
    paintWarn();
    paintLines();
    paintBlocks();
    paintWatch();
    paintAdjust();
    footer();
  };

  paint();
  const runId = readOnly ? old!.run : d().build?.run;
  void api.autoEdit().then((r) => {
    if (r.run && r.run.id === runId) run = r.run;
    if (!closed) paint();
  }, () => {});
  if (!readOnly)
    void api.journeyStretches().then((r) => {
      stretch = r.stretches.find((s) => s.run === runId) ?? null;
      if (!closed) paint();
    }, () => {});
  const off = ctx.onEvent((ev) => {
    if (ev.type === "auto-edit" && ev.run && ev.run.id === runId) {
      run = ev.run;
      if (working && ev.run.state !== "running") working = false;
      paint();
    }
    if (ev.type === "chat" && working) {
      const e = ev.event as { type?: string; busy?: boolean };
      if (e?.type === "state" && e.busy === false) {
        working = false;
        paint();
      }
    }
  });
  return () => {
    closed = true;
    stopWatch?.();
    off();
  };
}

registerJourneyScreen({ id: "review", mount });
