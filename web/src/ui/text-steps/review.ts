/**
 * S2c Review of the cuts (docs/TEXT-JOURNEY.md, section 5). Package P9.
 *
 * What is struck through leaves the video; what is not, stays; nothing is cut until
 * the next button. Six switches (one per kind, 3.8) with counts, the Pauses field
 * (D1: it opens with the last value chosen), ◀ ▶ through every cut, the text with the
 * marks (ScriptView, read only) and the popover of one cut (listen without it, keep it
 * or cut it too). The next button applies every struck cut as ONE edit (and, in
 * Automatic, creates the captions in the same edit).
 */
import type { ReviewCut } from "../../../../src/core/text-journey.js";
import { applyReview, LEVEL_KINDS, reviewSavings } from "../../../../src/core/text-journey.js";
import { buildScript, captionsFromScript, type ScriptDoc } from "../../../../src/core/script.js";
import { frameSize, type Project, type SubtitleStyle } from "../../../../src/schema/project.js";
import { fmtNumber, t, tn } from "../../../../src/i18n/index.js";
import { applyLastOrDefaultCaptionStyle } from "../../caption-defaults.js";
import { h } from "../dom.js";
import { iconButton, inlineIcon } from "../icons.js";
import { fmtClock, ScriptView, type ScriptMark } from "../script-view.js";
import { registerTextScreen, setTextPrefs, type TextCtx, type TextScreenModule } from "../text-mode.js";
import { aloneBack, aloneOf, aloneParams, toEditor } from "./alone.js";
import {
  analysedScripts,
  assetLabel,
  buildReview,
  cutsSession,
  KINDS,
  kindColor,
  kindName,
  minus,
  pauseCut,
  projectLength,
  sourcesOf,
  tokenAt,
  type Level,
} from "./cuts.js";

/** Listen without it: how much is played before and after the passage (s). */
const AROUND = 2;
/** The Pauses field: the shortest value it takes (s), and the longest. */
const PAUSE_LOWEST = 0.3;
const PAUSE_HIGHEST = 600;

/** "> 10 s" */
const pauseText = (v: number) => `> ${fmtNumber(v, { maximumFractionDigits: 1 })} s`;
/** The first number in what was typed ("> 1,5 s" → 1.5), or null. */
function parsePause(s: string): number | null {
  const m = /(\d+(?:[.,]\d+)?)/.exec(s);
  if (!m) return null;
  const v = Number.parseFloat(m[1].replace(",", "."));
  return Number.isFinite(v) && v > 0 ? Math.min(PAUSE_HIGHEST, Math.max(PAUSE_LOWEST, v)) : null;
}

/** Timeline time of a cut: from its first played token's start to its last's end. */
function cutSpan(doc: ScriptDoc, c: ReviewCut): { start: number; end: number } | null {
  const keys = new Set(c.keys);
  let start = Infinity;
  let end = -Infinity;
  for (const k of doc.tokens) {
    if (!keys.has(k.key) || k.cut) continue;
    start = Math.min(start, k.start);
    end = Math.max(end, k.end);
  }
  return Number.isFinite(start) ? { start, end } : null;
}

const isField = (el: Element | null) => !!el && (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement || (el as HTMLElement).isContentEditable);

/** The fixed assistant chips of S2c. */
const chips = () => [t("textCuts.chip.explain"), t("textCuts.chip.pauses"), t("textCuts.chip.sponsor")].map((x) => ({ title: x, prompt: x }));

/**
 * The next button: every struck cut (and the jump zoom) in ONE store.apply; in
 * Automatic the captions too, with the last look used or the default style (D2).
 * `nothing` ("Cut nothing"): no cut and no zoom, only Automatic's captions (9.3 X7).
 * Returns false when the edit could not be applied.
 */
async function applyAll(ctx: TextCtx, level: Level, doc: ScriptDoc, cuts: ReviewCut[], o: { auto: boolean; nothing?: boolean }): Promise<boolean> {
  const j = ctx.journey;
  const store = ctx.store;
  const p = store.project;
  const sources = sourcesOf(store);
  const auto = o.auto;
  const enabled = o.nothing ? 0 : cuts.filter((c) => c.enabled).length;
  let next: Project = o.nothing ? p : applyReview(p, sources, doc, cuts, { jumpZoom: j.jumpZoom });
  let captions = 0;
  if (auto) {
    const doc2 = buildScript(next, sources, analysedScripts(ctx));
    const withCaps = captionsFromScript(next, sources, doc2);
    const before = new Set(p.subtitles.items.map((it) => it.id ?? ""));
    let patch: Partial<SubtitleStyle> | null = null;
    const { width, height } = frameSize(p);
    await applyLastOrDefaultCaptionStyle(width, height, (pt) => (patch = pt));
    const out = structuredClone(withCaps);
    for (const [k, v] of Object.entries(patch ?? {})) {
      if (v === undefined) delete (out.subtitles.style as Record<string, unknown>)[k];
      else (out.subtitles.style as Record<string, unknown>)[k] = v;
    }
    if (out.subtitles.items.length) out.subtitles.hidden = false;
    captions = out.subtitles.items.filter((it) => it.clip && !before.has(it.id ?? "")).length;
    next = out;
  }
  if (next !== p && !store.apply(next)) return false;
  if (next !== p) {
    j.added.cuts += enabled;
    if (j.jumpZoom && enabled && store.project.clips.some((c) => c.autoZoom !== undefined)) j.added.jumpZoom = true;
    j.added.captions += captions;
  }
  // What was not applied stays proposed for the editor (Suggestions), switched off: the person kept it.
  j.review = buildReview(ctx, level, null).cuts.map((c) => (c.enabled ? { ...c, enabled: false } : c));
  return true;
}

export const reviewScreen: TextScreenModule = {
  id: "review",
  mount(host, ctx, params) {
    const j = ctx.journey;
    const s = cutsSession(j);
    // Opened alone (More actions → Suggest cuts): "Back to the text", and next ends in the editor.
    const alone = aloneOf(params);
    const level: Level | null = s.reviewLevel ?? (j.level !== "manual" ? j.level : null);
    if (!level) {
      setTimeout(() => ctx.go("cuts", alone ? aloneParams(alone) : undefined));
      return () => {};
    }
    s.reviewLevel = level;
    if (!s.kinds) s.kinds = new Set(LEVEL_KINDS[level]);
    // D1: the Pauses field opens with the last value chosen anywhere.
    j.pauseMin = pauseCut();
    const store = ctx.store;
    const auto = j.mode === "auto" && !alone;
    const offs: (() => void)[] = [];
    let { doc, cuts } = buildReview(ctx, level, j.review);
    j.review = cuts;
    let current = cuts.length ? 0 : -1;
    let applying = false;

    ctx.setChips(chips(), "cuts");
    ctx.timeline.setRows(["suggestions", "words", "speech", "captions"]);

    // ---- header
    const lenNow = h("span", {}, "");
    const lenAfter = h("strong", { class: "rev-after" }, "");
    const head = h(
      "div",
      { class: "tc-head" },
      h("div", { class: "tc-titles" }, h("h1", { class: "tc-title" }, t("textCuts.reviewTitle")), h("p", { class: "tc-sub" }, t("textCuts.reviewSub"))),
      h("span", { class: "rev-len", "data-tip": t("textCuts.lengthTip") }, lenNow, " → ", lenAfter),
    );

    // ---- the six switches (3 × 2)
    const kindEls = new Map<string, { box: HTMLElement; sw: HTMLButtonElement; count: HTMLElement }>();
    const pause = h("input", { type: "text", class: "rev-pause", "data-act": "rev-pause", "aria-label": t("textCuts.pauseMin"), value: pauseText(j.pauseMin) }) as HTMLInputElement;
    pause.addEventListener("input", () => {
      const v = parsePause(pause.value);
      if (v !== null && v !== j.pauseMin) setPause(v);
    });
    pause.addEventListener("change", () => (pause.value = pauseText(j.pauseMin)));
    pause.addEventListener("keydown", (e) => {
      if (e.key === "Enter") pause.blur();
    });
    const grid = h("div", { class: "rev-kinds" });
    for (const k of KINDS) {
      const sw = h("button", { type: "button", role: "switch", class: "rev-switch", "data-act": "rev-kind", "data-kind": k, "aria-label": kindName(k), "aria-checked": "false" }, h("span", { class: "rev-knob" })) as HTMLButtonElement;
      sw.onclick = () => toggleKind(k);
      const count = h("span", { class: "rev-kcount" }, "");
      const box = h(
        "div",
        { class: "rev-kind", "data-kind": k, style: `--kc: ${kindColor(k)}` },
        sw,
        h("span", { class: "rev-dot", "aria-hidden": "true" }),
        h("span", { class: "rev-kname" }, h("span", {}, kindName(k)), k === "pausa" ? pause : null),
        count,
      );
      kindEls.set(k, { box, sw, count });
      grid.append(box);
    }

    // ---- the file in view, "cut 7 of 52", ◀ ▶
    const fileName = h("span", { class: "rev-file-name" }, "");
    const of = h("span", { class: "rev-of" }, "");
    const prev = iconButton("arrowLeft", t("textCuts.prev"), () => step(-1), { cls: "rev-arrow", data: { act: "rev-prev" } });
    const nextB = iconButton("arrowRight", t("textCuts.next"), () => step(1), { cls: "rev-arrow", data: { act: "rev-next" } });
    const fileEl = h("span", { class: "rev-file" }, inlineIcon("film", 13), fileName);
    const nav = h("div", { class: "rev-nav" }, fileEl, h("span", { class: "spacer" }), of, prev, nextB);

    const textHost = h("div", { class: "rev-text" });
    const wrap = h("div", { class: "tc-screen tc-review" }, head, grid, nav, textHost);
    host.append(wrap);

    const view = new ScriptView(textHost, {
      doc,
      marks: new Map(),
      asset: (id) => assetLabel(store.project, id),
      onWord: (key) => {
        closePop();
        const k = doc.tokens.find((x) => x.key === key);
        if (k && !k.cut) ctx.playback.seek(k.start);
      },
      onMark: (id, anchor) => {
        const i = cuts.findIndex((c) => c.id === id);
        if (i < 0) return;
        current = i;
        view.setCurrent(id);
        paintNav();
        openPop(anchor);
      },
    });
    offs.push(() => view.destroy());

    // ---- painting

    function paint(): void {
      const marks = new Map<string, ScriptMark>();
      for (const c of cuts) for (const k of c.keys) marks.set(k, { look: c.enabled ? "struck" : "dotted", color: kindColor(c.kind), id: c.id });
      view.update({ doc, marks });
      if (current >= cuts.length) current = cuts.length - 1;
      view.setCurrent(current >= 0 ? cuts[current].id : null);
      const len = projectLength(store);
      lenNow.textContent = fmtClock(len);
      lenAfter.textContent = fmtClock(Math.max(0, len - reviewSavings(doc, cuts)));
      for (const k of KINDS) {
        const el = kindEls.get(k)!;
        const list = cuts.filter((c) => c.kind === k);
        const any = list.length > 0;
        const on = any && !!s.kinds?.has(k);
        const struck = list.filter((c) => c.enabled);
        el.sw.setAttribute("aria-checked", String(on));
        el.sw.disabled = !any;
        el.box.classList.toggle("on", on);
        el.box.classList.toggle("empty", !any);
        el.count.textContent = on ? `${struck.length} · ${minus(reviewSavings(doc, struck))}` : `${list.length} · ${t("textCuts.stays")}`;
      }
      const n = cuts.filter((c) => c.enabled).length;
      ctx.setStep(alone ? null : 2, alone ? undefined : tn("textCuts.cuts", n));
      ctx.setFooter({
        back: alone ? aloneBack(ctx, alone) : { label: t("textShell.back"), onClick: () => ctx.go("cuts") },
        // Alone, "Back to the text" is the way out without cutting. Automatic: straight to the editor, with the captions (X7).
        secondary: alone ? undefined : { label: t("textCuts.cutNothing"), onClick: () => (auto ? void next(true) : ctx.go("captions")) },
        next: {
          step: auto || alone ? t("textCuts.editor") : t("textShell.step3"),
          what: auto ? (n ? tn("textCuts.appliesAuto", n) : t("textCuts.createsCaptions")) : n ? tn("textCuts.applies", n) : t("textCuts.noCuts"),
          onClick: () => void next(),
        },
      });
      paintNav();
      if (pop) refreshPop();
    }

    function paintNav(): void {
      of.textContent = cuts.length ? t("textCuts.cutOf", { i: String(current + 1), n: String(cuts.length) }) : "";
      prev.disabled = nextB.disabled = cuts.length === 0;
      paintFile();
    }

    /**
     * The file name of the paragraph in view. Not repeated while that paragraph's own file header
     * shows right below (the first paragraph of a file, its header not scrolled away).
     */
    function paintFile(): void {
      const scroller = wrap.closest<HTMLElement>(".tm-content");
      let assetId = doc.blocks[0]?.assetId;
      let headerShows = !!textHost.querySelector(".sv-para .sv-file");
      if (scroller) {
        const edge = Math.max(scroller.getBoundingClientRect().top, textHost.getBoundingClientRect().top);
        const top = edge + 12;
        headerShows = false;
        for (const el of textHost.querySelectorAll<HTMLElement>(".sv-para")) {
          const r = el.getBoundingClientRect();
          if (r.bottom < top) continue;
          const w = el.querySelector<HTMLElement>(".sv-w[data-k]");
          const k = w && doc.tokens.find((x) => x.key === w.dataset.k);
          if (k) assetId = k.assetId;
          const head = el.querySelector<HTMLElement>(".sv-file");
          headerShows = !!head && head.getBoundingClientRect().top >= edge - 1;
          break;
        }
      }
      fileName.textContent = assetId ? (assetLabel(store.project, assetId)?.name ?? assetId) : "";
      // Hidden, not removed: the counter and the arrows keep their place.
      fileEl.style.visibility = headerShows ? "hidden" : "";
    }
    const scroller = wrap.closest<HTMLElement>(".tm-content");
    if (scroller) {
      let raf = 0;
      const onScroll = () => {
        cancelAnimationFrame(raf);
        raf = requestAnimationFrame(paintFile);
      };
      scroller.addEventListener("scroll", onScroll, { passive: true });
      offs.push(() => (scroller.removeEventListener("scroll", onScroll), cancelAnimationFrame(raf)));
    }

    // ---- changes

    function rebuild(): void {
      const id = current >= 0 ? cuts[current]?.id : undefined;
      ({ doc, cuts } = buildReview(ctx, level!, cuts));
      j.review = cuts;
      const i = id ? cuts.findIndex((c) => c.id === id) : -1;
      current = i >= 0 ? i : cuts.length ? Math.min(Math.max(0, current), cuts.length - 1) : -1;
      paint();
    }

    /** D1: every change of the field is the new last value; the pauses are marked again at once. */
    function setPause(v: number): void {
      j.pauseMin = v;
      setTextPrefs({ pauseCut: v });
      rebuild();
    }

    /** On: every confident cut of the kind is struck. Off: none is. */
    function toggleKind(k: (typeof KINDS)[number]): void {
      const on = !s.kinds!.has(k);
      if (on) s.kinds!.add(k);
      else s.kinds!.delete(k);
      cuts = cuts.map((c) => (c.kind !== k ? c : { ...c, enabled: on && c.confident }));
      j.review = cuts;
      paint();
    }

    function toggleCut(i: number): void {
      const c = cuts[i];
      if (!c) return;
      cuts = cuts.map((x, n) => (n === i ? { ...x, enabled: !x.enabled } : x));
      j.review = cuts;
      paint();
    }

    function goTo(i: number): void {
      if (!cuts.length) return;
      current = ((i % cuts.length) + cuts.length) % cuts.length;
      const c = cuts[current];
      closePop();
      view.setCurrent(c.id);
      view.reveal(c.keys[0]);
      const span = cutSpan(doc, c);
      if (span) ctx.playback.seek(span.start);
      paintNav();
    }
    function step(d: number): void {
      goTo(current < 0 ? 0 : current + d);
    }

    // ---- the popover of one cut

    let pop: HTMLElement | null = null;
    function anchorOf(id: string): HTMLElement | null {
      return textHost.querySelector<HTMLElement>(`.sv-mark[data-mark="${CSS.escape(id)}"]`);
    }
    function openPop(anchor: HTMLElement): void {
      closePop();
      pop = h("div", { class: "rev-pop", role: "dialog" });
      wrap.append(pop);
      refreshPop(anchor);
    }
    function refreshPop(anchor?: HTMLElement | null): void {
      const c = cuts[current];
      if (!pop || !c) return closePop();
      const a = anchor ?? anchorOf(c.id);
      if (!a) return closePop();
      const listen = h("button", { type: "button", class: "btn rev-pop-btn", "data-act": "rev-listen" }, inlineIcon("play", 14), h("span", {}, c.enabled ? t("textCuts.listenWithout") : t("textCuts.listen")));
      listen.onclick = () => listenTo(c);
      const keep = c.enabled
        ? h("button", { type: "button", class: "btn rev-pop-btn", "data-act": "rev-keep" }, inlineIcon("restore", 14), h("span", {}, t("textCuts.keep")))
        : h("button", { type: "button", class: "btn rev-pop-btn", "data-act": "rev-cut" }, inlineIcon("trash", 14), h("span", {}, t("textCuts.cutToo")));
      keep.onclick = () => toggleCut(current);
      pop.style.setProperty("--kc", kindColor(c.kind));
      pop.replaceChildren(
        h("span", { class: "rev-dot", "aria-hidden": "true" }),
        h("span", { class: "rev-pop-text" }, c.note ? `${kindName(c.kind)} · ${c.note}` : kindName(c.kind)),
        listen,
        keep,
      );
      // Right above the passage, inside the screen (it scrolls with the text).
      const wr = wrap.getBoundingClientRect();
      const ar = a.getBoundingClientRect();
      const pw = pop.offsetWidth;
      const left = Math.max(0, Math.min(ar.left - wr.left, wrap.clientWidth - pw));
      pop.style.left = `${left}px`;
      pop.style.top = `${ar.top - wr.top - pop.offsetHeight - 6}px`;
    }
    function closePop(): void {
      pop?.remove();
      pop = null;
    }
    const outside = (e: MouseEvent) => {
      if (!pop) return;
      const el = e.target as Element | null;
      if (el && (pop.contains(el) || el.closest(".sv-mark[data-mark]"))) return;
      closePop();
    };
    document.addEventListener("mousedown", outside, true);
    offs.push(() => document.removeEventListener("mousedown", outside, true));
    offs.push(closePop);

    // ---- listening

    let listening: { start: number; end: number; skip: boolean; jumped: boolean; stopAt: number; from: number } | null = null;
    function listenTo(c: ReviewCut): void {
      const span = cutSpan(doc, c);
      if (!span) return;
      if (c.enabled) {
        // Listen without it: 2 s before, skip the passage, 2 s after.
        const from = Math.max(0, span.start - AROUND);
        listening = { start: span.start, end: span.end, skip: true, jumped: false, stopAt: span.end + AROUND, from };
        ctx.playback.seek(from);
      } else {
        listening = { start: span.start, end: span.end, skip: false, jumped: false, stopAt: span.end, from: span.start };
        ctx.playback.seek(span.start);
      }
      ctx.playback.play();
    }
    offs.push(
      ctx.playback.onTime((tt) => {
        view.setPlayhead(tokenAt(doc, tt)?.key ?? null);
        const l = listening;
        if (!l) return;
        // Moved elsewhere by the person: listening ends.
        if (tt < l.from - 0.3 || tt > l.stopAt + 0.5) {
          listening = null;
          return;
        }
        if (l.skip && !l.jumped && tt >= l.start - 0.02) {
          l.jumped = true;
          ctx.playback.seek(l.end);
          ctx.playback.play();
          return;
        }
        if (tt >= l.stopAt && (!l.skip || l.jumped)) {
          listening = null;
          ctx.playback.pause();
        }
      }),
    );
    offs.push(() => {
      if (listening) ctx.playback.pause();
      listening = null;
    });

    // ---- keys: Tab / Shift+Tab or ← / → walk the cuts; with the popover open Space keeps or cuts, Enter listens, Esc closes it

    const keys = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const active = document.activeElement;
      const inField = isField(active);
      const take = () => (e.preventDefault(), e.stopPropagation());
      if (pop && !inField) {
        if (e.key === "Escape") return (take(), closePop());
        if (e.key === " ") return (take(), toggleCut(current));
        if (e.key === "Enter") return (take(), cuts[current] && listenTo(cuts[current]));
      }
      if (inField) return;
      // Tab walks the cuts only while the focus is not on a control (keyboard users still reach the buttons).
      const free = !active || active === document.body || textHost.contains(active);
      if (e.key === "Tab" && free) return (take(), step(e.shiftKey ? -1 : 1));
      if ((e.key === "ArrowRight" || e.key === "ArrowLeft") && !e.shiftKey && !active?.closest("[role=radiogroup]")) return (take(), step(e.key === "ArrowRight" ? 1 : -1));
    };
    document.addEventListener("keydown", keys, true);
    offs.push(() => document.removeEventListener("keydown", keys, true));

    // ---- the next button

    /** The next button, or (`nothing`) Automatic's "Cut nothing": the captions without any cut. */
    async function next(nothing = false): Promise<void> {
      if (applying) return;
      applying = true;
      try {
        // On the project as it is now, with the person's choices.
        ({ doc, cuts } = buildReview(ctx, level!, cuts));
        const ok = await applyAll(ctx, level!, doc, cuts, { auto, nothing });
        if (!ok) {
          ctx.message(t("script.editFailed"), "error");
          return;
        }
        closePop();
        if (alone) toEditor(ctx, alone);
        else ctx.go(auto ? "editor" : "captions");
      } finally {
        applying = false;
      }
    }

    offs.push(store.on((reason) => (reason === "project" || reason === "media") && !applying && rebuild()));
    paint();
    if (current >= 0) view.setCurrent(cuts[current].id);
    return () => {
      for (const off of offs) off();
    };
  },
};

registerTextScreen(reviewScreen);
