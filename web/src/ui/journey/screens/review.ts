/** S10. Review: what was done, on the real result, with a way back to any decision (docs/AI-JOURNEY.md 18). */
import type { AutoEditRun } from "../../../../../src/core/auto-edit.js";
import { contentKey } from "../../../../../src/core/content-key.js";
import { leftOut, stations, value, type JourneyDraft } from "../../../../../src/core/journey-draft.js";
import { shotsOf, stretchSpan, type DirectorScript, type StepId, type Stretch } from "../../../../../src/core/journey.js";
import { resolveTimeline } from "../../../../../src/core/timeline.js";
import { t, tn } from "../../../../../src/i18n/index.js";
import { api } from "../../../api.js";
import { spinner } from "../../ai-busy.js";
import { h } from "../../dom.js";
import { iconButton, inlineIcon } from "../../icons.js";
import { markdown } from "../../markdown.js";
import { memoryTags } from "../../memory-tags.js";
import { fmtClock } from "../../script-view.js";
import { blockRow, editBlocks, scriptRows, tile } from "../edit-parts.js";
import { registerJourneyScreen } from "../journey-mode.js";
import { valueLabel } from "../source-mark.js";
import type { JourneyCtx } from "../types.js";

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
  main.append(h("h1", { class: "jm-h1" }, readOnly ? t("journey.review.stretch", { n: old!.n }) : t("journey.review.title")), tiles, warn, h("div", { class: "jm-sec" }, blocks, left), h("div", { class: "jm-sec" }, h("div", { class: "jm-small-caps" }, t("journey.step.script")), linesEl), mems);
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

  const reopen = (screen: "script" | "request" | StepId, beat?: string) => {
    if (readOnly) return;
    ctx.reopen(screen, beat);
  };

  const paintTiles = () => {
    const st = stretch?.review.stats;
    const s = script();
    const out: HTMLElement[] = [];
    if (st) {
      if (st.from && Math.abs(st.from - st.to) > 0.5) out.push(tile(`${fmtClock(st.from)} → ${fmtClock(st.to)}`, t("journey.review.length")));
      else out.push(tile(fmtClock(st.to), t("journey.review.length")));
      if (st.aspect) out.push(tile(st.aspect, t("journey.review.format")));
      // From the script when there is one: a build kept before inserts stopped counting as shots says too many.
      const shots = (s && shotsOf(s).length) || st.beats;
      if (shots) out.push(tile(String(shots), tn("journey.review.beats", shots)));
      if (st.animations) out.push(tile(String(st.animations), tn("journey.review.animations", st.animations)));
    } else if (s) out.push(tile(fmtClock(s.seconds), t("journey.review.length")));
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
      out.push(b);
    }
    tiles.replaceChildren(...out);
  };

  const paintWarn = () => {
    const els: HTMLElement[] = [];
    if (d().build?.basic && !readOnly) {
      const c = h("button", { type: "button", class: "btn sm", "data-act": "connect" }, t("journey.connect"));
      c.onclick = () => ctx.openSettings("assistentes");
      els.push(h("div", { class: "jm-bar warn" }, inlineIcon("warning", 14), h("span", { class: "jm-bar-text" }, t("journey.review.basic")), c));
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
      els.push(h("div", { class: "jm-bar" }, inlineIcon("bookmark", 14), h("span", { class: "jm-bar-text" }, t("journey.review.stillValid", { text: m.text })), keep, forget));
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
    const order = mismatch().find((m) => m.field === "script.order");
    const els: HTMLElement[] = [];
    if (order) {
      const f = h("button", { type: "button", class: "btn sm", "data-act": "mismatch-fix", "data-field": "script.order" }, t("journey.review.fix"));
      f.onclick = () => fix("script.order", order.wanted);
      els.push(h("div", { class: "jm-mismatch" }, h("span", { "data-tip": t("journey.review.orderMismatch", { got: order.got }) }, inlineIcon("warning", 14)), h("span", {}, t("journey.review.orderMismatch", { got: order.got })), ...(readOnly ? [] : [f])));
    }
    els.push(...scriptRows(s, { done: true, ...(readOnly ? {} : { edit: (beat: string) => reopen("script", beat) }) }));
    linesEl.replaceChildren(...els);
  };

  const paintBlocks = () => {
    const f = fields();
    const mm = new Map(mismatch().map((m) => [m.field, m]));
    const track = readOnly ? undefined : d().music.track?.title;
    const facts = { ...(!readOnly && d().text.cut.length ? { cuts: d().text.cut.length } : {}), ...(track ? { track } : {}) };
    const els = editBlocks(stepsOn(), f, facts, readOnly ? [] : d().plan?.asks).map((b) => {
      const miss = b.fields.map((x) => mm.get(x)).find(Boolean);
      const extra: HTMLElement[] = [];
      if (miss && !readOnly) {
        const fx = h("button", { type: "button", class: "btn sm", "data-act": "mismatch-fix", "data-field": miss.field }, t("journey.review.fix"));
        fx.onclick = () => fix(miss.field, miss.wanted);
        extra.push(fx);
      }
      if (b.id === "captions") extra.push(iconButton("textLines", t("journey.review.lines"), () => ctx.openText({ tab: "captions" }), { cls: "sm flat", data: { act: "captions-lines" } }));
      return blockRow(b, {
        extra,
        ...(readOnly ? {} : { open: () => reopen(b.screen) }),
        ...(miss ? { warn: t("journey.review.mismatch", { wanted: valueLabel(miss.field, miss.wanted), got: valueLabel(miss.field, miss.got) }) } : {}),
      });
    });
    blocks.replaceChildren(...els);
    mems.replaceChildren(...(run?.memories?.length ? [memoryTags(run.memories, () => ctx.openSettings("memorias"), { label: true })] : []));
    left.replaceChildren(
      ...(readOnly
        ? []
        : leftOut(d())
            .filter((l) => l.applicable && !stepsOn().includes(l.id))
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
    const b = h("button", { type: "button", class: "btn jm-watch-btn", "data-act": "watch" }, inlineIcon(playing ? "pause" : "play", 14), h("span", {}, t("journey.review.watch")), h("span", { class: "jm-muted" }, ` · ${fmtClock(len)}`));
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
    // The same box as the assistant's: Enter sends, Shift+Enter breaks the line. What was typed stays while the screen is drawn again.
    const kept = adjust.querySelector<HTMLTextAreaElement>("[data-act=adjust-input]")?.value ?? "";
    const input = h("textarea", { rows: 2, "data-act": "adjust-input", maxlength: "500", placeholder: t("journey.review.ask"), "aria-label": t("journey.review.ask"), disabled: working || d().build?.basic === true }) as HTMLTextAreaElement;
    input.value = working ? "" : kept;
    const go = h("button", { type: "submit", class: "ib sm jm-ask-send", "aria-label": t("journey.ask.send"), "data-tip": t("journey.ask.send"), disabled: input.disabled }, working ? spinner(14) : inlineIcon("send", 15));
    const form = h("form", { class: "jm-ask" }, input, h("div", { class: "jm-ask-bar" }, inlineIcon("sparkle", 14), h("span", { class: "jm-gap" }), go));
    form.onsubmit = (e) => {
      e.preventDefault();
      const v = input.value.trim();
      if (v) void send(v, v.slice(0, 40));
    };
    input.onkeydown = (e) => {
      e.stopPropagation();
      if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        form.requestSubmit();
      }
    };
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
  // What was put right since the build (a "Fix", a follow-up, a change by hand) is no longer marked.
  const recheck = () => {
    if (readOnly || !runId || !stretch?.review.mismatch.length) return;
    void api.journeyRecheck(runId).then((r) => {
      stretch = r.stretch;
      if (!closed) paint();
    }, () => {});
  };
  if (!readOnly)
    void api.journeyStretches().then((r) => {
      stretch = r.stretches.find((s) => s.run === runId) ?? null;
      if (!closed) paint();
      recheck();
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
        recheck();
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
