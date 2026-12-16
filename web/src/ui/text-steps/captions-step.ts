/**
 * S3 Captions: what and how (docs/TEXT-JOURNEY.md, section 5). Package P10.
 *
 * The caption style panel of S3.1 to S3.4 (`captionStylePanel`, wired to the store by
 * `captionStyleView`) under the title and the Everything / Key words only (AI) / No
 * captions control, with the journey footer. The look starts from the last one used
 * (D2) when the project has no captions yet: pending (shown by the panel, never in
 * the project) until a change or Next applies it. Next creates the captions for every
 * speech clip in one undo step, together with the pending look (key words: after the
 * AI chose them, row by row).
 */
import type { SubtitleStyle } from "../../../../src/schema/project.js";
import type { JourneyState } from "../../../../src/core/text-journey.js";
import { t } from "../../../../src/i18n/index.js";
import {
  applyKeywordCaptions,
  captionDraft,
  captionStartLook,
  captionStyleView,
  fmtCaptionTime,
  fullCaptions,
  mediaSources,
  runKeywords,
  runTranslate,
  styledProject,
  type CaptionPreviewHook,
  type KeywordRun,
  type PendingLook,
} from "../caption-lines.js";
import { stableJson } from "../../../../src/core/content-key.js";
import { captionShowTime } from "../../../../src/core/captions.js";
import { h } from "../dom.js";
import { registerTextScreen, type FooterSpec, type TextCtx, type TextScreenModule } from "../text-mode.js";
import { aloneBack, aloneOf, toEditor } from "./alone.js";
import { watchDoc } from "./sources.js";

/** What the captions show (S3 header). */
export type CaptionWhat = "all" | "keywords" | "none";

/** The choice of this journey (in memory, like the rest of the journey: not in the project). */
const whatOf = new WeakMap<JourneyState, CaptionWhat>();
/** The starting look (D2) of this journey, not applied yet (`{}` once applied, or when there is none). */
const lookOf = new WeakMap<JourneyState, Partial<SubtitleStyle>>();
/** The project's `subtitles.style` (stableJson) when the pending look was set. */
const baseOf = new WeakMap<JourneyState, string>();

const WHATS: { id: CaptionWhat; label: () => string; tip: () => string }[] = [
  { id: "all", label: () => t("textCaptions.all"), tip: () => t("textCaptions.allTip") },
  { id: "keywords", label: () => t("textCaptions.keywords"), tip: () => t("textCaptions.keywordsTip") },
  { id: "none", label: () => t("textCaptions.none"), tip: () => t("textCaptions.noneTip") },
];

/** Captions added by the journey in this visit (the E4 toast). */
function countNew(before: { id?: string }[], after: { id?: string }[]): number {
  const had = new Set(before.map((x) => x.id).filter(Boolean));
  return after.filter((x) => !x.id || !had.has(x.id)).length;
}

function mount(host: HTMLElement, ctx: TextCtx, params?: Record<string, unknown>): () => void {
  const store = ctx.store;
  const journey = ctx.journey;
  // Opened alone (More actions "Style and animation", the Captions tab's button): the panel, no step bar,
  // "Back to the text" (or "to the captions"); what to caption is asked only while there are no captions.
  const alone = aloneOf(params);
  // The look was shown: "Finish and go to the timeline" leaves at once from now on.
  journey.styleSeen = true;
  const hasCaptions = () => store.project.subtitles.items.length > 0;
  let what: CaptionWhat = alone ? "all" : (whatOf.get(journey) ?? "all");
  const setWhat = (w: CaptionWhat) => {
    what = w;
    if (!alone) whatOf.set(journey, w);
  };
  /** The step bar (none when alone). */
  const step = (note?: string) => ctx.setStep(alone ? null : 4, alone ? undefined : note);
  let run: KeywordRun | { cancel(): void } | null = null;
  let alive = true;

  // D2: the look starts from the last one used, else the default style (once per journey, only
  // without captions). It stays pending: the panel shows it, the project gets it with the first
  // change or with Next, and "No captions" or Back leave the project as it was.
  const pending: PendingLook = {
    get: () => {
      if (store.project.subtitles.items.length) return {};
      const look = lookOf.get(journey) ?? {};
      // A drag or a corner on the preview wrote the look plus the change into the style: the
      // look is in the project now, so it no longer counts (compared by value: every apply
      // builds a new style object).
      if (Object.keys(look).length && baseOf.get(journey) !== stableJson(store.project.subtitles.style)) return {};
      return look;
    },
    clear: () => lookOf.set(journey, {}),
  };
  if (!lookOf.has(journey)) {
    const waiting: Partial<SubtitleStyle> = {};
    lookOf.set(journey, waiting);
    captionStartLook(store).then(
      (look) => {
        // Not when a change was applied meanwhile (it cleared the look).
        if (lookOf.get(journey) === waiting) {
          lookOf.set(journey, look);
          baseOf.set(journey, stableJson(store.project.subtitles.style));
        }
        if (!alive) return;
        style.refresh();
        preview();
        showCaption();
      },
      (e: Error) => ctx.message(e.message, "error"),
    );
  }

  step();
  ctx.setChips(
    [
      { title: t("textCaptions.chipReels"), prompt: t("textCaptions.chipReelsPrompt") },
      { title: t("textCaptions.chipAnimation"), prompt: t("textCaptions.chipAnimationPrompt") },
      { title: t("textCaptions.chipNumbers"), prompt: t("textCaptions.chipNumbersPrompt") },
    ],
    "captions",
  );
  ctx.timeline.setRows(["words", "speech", "captions"]);

  const seg = h("div", { class: "s3-what", role: "radiogroup", "aria-label": t("textCaptions.what") });
  const head = h("div", { class: "s3-head" }, h("h1", { class: "s3-title" }, t("textCaptions.title")), seg);
  const busy = h("div", { class: "s3-busy", hidden: true });
  const rowsHost = h("div", { class: "s3-rows", role: "list", hidden: true });
  const style = captionStyleView(store, ctx, { pending });
  const body = h("div", { class: "s3-body" }, style.el);
  host.append(h("div", { class: "s3" }, head, busy, rowsHost, body));

  // The preview shows the captions Next would create, in the look of the panel, while there are
  // none yet (S3.4: dragged and resized there). The shell gives the hook (see the hand-off).
  const hook = (ctx as TextCtx & CaptionPreviewHook).previewProject?.bind(ctx);
  const preview = () => {
    if (!hook) return;
    if (!alive || what === "none") return hook(null);
    const sources = mediaSources(store);
    hook((real) => captionDraft(real, pending.get(), sources, ctx.doc()));
  };

  const paint = () => {
    seg.replaceChildren(
      ...WHATS.map((w) => {
        const on = w.id === what;
        const b = h("button", { type: "button", role: "radio", class: `s3-what-btn${on ? " on" : ""}`, "aria-checked": String(on), "data-act": "cap-what", "data-what": w.id, "data-tip": w.tip(), disabled: !!run }, w.label());
        b.onclick = () => {
          if (run || what === w.id) return;
          setWhat(w.id);
          paint();
        };
        return b;
      }),
    );
    // With captions already, the panel changes them live; Everything / Key words is the Review's (its Key words button).
    seg.hidden = hasCaptions();
    // "No captions": the rest of the screen is dimmed.
    body.classList.toggle("dim", what === "none");
    body.inert = what === "none" || !!run;
    preview();
    footer();
  };

  const footer = () => {
    if (alone) {
      const make = !hasCaptions();
      return ctx.setFooter({
        back: aloneBack(ctx, alone, () => run?.cancel()),
        next: {
          // Shown by "Finish and go to the timeline": the last step, its button finishes.
          step: alone.finish ? t("textShell.finish") : t("textCaptions.editor"),
          what: !make ? undefined : what === "none" ? t("textCaptions.noCaptions") : t("textCaptions.creates"),
          busy: !!run,
          // With captions already, the panel changed them live: nothing more to create.
          onClick: () => {
            const then = alone.finish ? () => ctx.finish() : () => toEditor(ctx, alone);
            if (make) create(then);
            else then();
          },
        },
      });
    }
    const review = () => ctx.go("editor", { tab: "captions" });
    const f: FooterSpec = {
      back: {
        label: t("textShell.back"),
        onClick: () => {
          run?.cancel();
          ctx.go("editor");
        },
      },
      next:
        what === "none" && !hasCaptions()
          ? { step: t("textShell.finishEdit"), what: t("textCaptions.noCaptions"), finish: true, onClick: () => ctx.finish() }
          : { step: t("textShell.step5"), what: hasCaptions() ? undefined : t("textCaptions.creates"), busy: !!run, onClick: () => (hasCaptions() ? review() : create(review)) },
    };
    ctx.setFooter(f);
  };

  /** Next (or "Create captions and go to the timeline"): the captions in one undo step, then `then`. */
  const create = (then: () => void) => {
    if (run) return;
    if (what === "none") return then();
    const p = store.project;
    const sources = mediaSources(store);
    if (what === "all") {
      // The captions and the pending look: one undo step.
      const look = pending.get();
      const next = fullCaptions(styledProject(p, look), sources, ctx.doc());
      if (next !== p && store.apply(next)) {
        if (Object.keys(look).length) pending.clear();
        journey.added.captions += countNew(p.subtitles.items, store.project.subtitles.items);
      }
      return translated(then);
    }
    // Key words: the phrases full captions would make, each with a spinner until the AI read it.
    const phrases = fullCaptions(p, sources, ctx.doc());
    const rows = (phrases === p ? [] : phrases.subtitles.items).map((it) =>
      h("div", { class: "s3-row", role: "listitem" }, h("span", { class: "s3-row-time" }, fmtCaptionTime(it.start)), h("span", { class: "s3-row-text" }, it.text)),
    );
    rowsHost.replaceChildren(...rows);
    const stop = () => {
      run = null;
      rowsHost.hidden = true;
      rowsHost.replaceChildren();
      body.hidden = false;
      step();
      paint();
    };
    rowsHost.hidden = false;
    body.hidden = true;
    run = runKeywords({
      ctx,
      store,
      rows,
      header: busy,
      onProgress: (f) => step(`${Math.round(f * 100)}%`),
      onWords: (words) => {
        const before = store.project;
        const look = pending.get();
        const ok = applyKeywordCaptions(store, ctx.doc(), words, look);
        stop();
        if (ok) {
          if (Object.keys(look).length) pending.clear();
          journey.added.captions += countNew(before.subtitles.items, store.project.subtitles.items);
        }
        translated(then);
      },
      onCancel: stop,
      // Failed: the reason with Try again and the way forward stays above the panel.
      onFail: stop,
      onRetry: () => create(then),
      // Without the AI: back to "Everything" on this screen.
      forward: {
        label: t("textCaptions.backToFull"),
        icon: "caption",
        act: "capl-full",
        onClick: () => {
          setWhat("all");
          paint();
        },
      },
    });
    paint();
  };

  /**
   * "Translate to" was chosen (Sources or Text: `subtitles.language`): the captions just made,
   * in the language spoken, are translated row by row (one more undo step), then `then`.
   */
  const translated = (then: () => void) => {
    const lang = store.project.subtitles.language;
    if (!lang || !store.project.subtitles.items.length) return then();
    const rows = store.project.subtitles.items.map((it) =>
      h("div", { class: "s3-row", role: "listitem" }, h("span", { class: "s3-row-time" }, fmtCaptionTime(it.start)), h("span", { class: "s3-row-text" }, it.text)),
    );
    rowsHost.replaceChildren(...rows);
    rowsHost.hidden = false;
    body.hidden = true;
    run = runTranslate({
      ctx,
      store,
      language: lang,
      base: () => store.project,
      rows,
      header: busy,
      onEnd: () => {
        run = null;
        rowsHost.hidden = true;
        rowsHost.replaceChildren();
        body.hidden = false;
        step();
        paint();
        then();
      },
    });
    paint();
  };

  // This step frames a caption on the preview with its handles at once (no click), so it is clear
  // that it can be dragged and resized there: when none shows at the playhead, the playhead goes
  // to a moment the first caption from there shows whole. Once per visit (the person may move it).
  let shown = false;
  function showCaption(): void {
    if (shown || !alive || what === "none") return;
    const p = hasCaptions() ? store.project : captionDraft(store.project, pending.get(), mediaSources(store), ctx.doc());
    const items = p.subtitles.items;
    if (!items.length) return;
    shown = true;
    const now = ctx.playback.time();
    if (items.some((it) => now >= it.start && now < it.end)) return;
    const next = items.findIndex((it) => it.start >= now);
    const i = next < 0 ? 0 : next;
    ctx.playback.seek(captionShowTime(p, i) ?? items[i].start);
  }
  const offDoc = watchDoc(ctx, () => showCaption());

  paint();
  showCaption();
  return () => {
    run?.cancel();
    style.destroy();
    offDoc();
    alive = false;
    hook?.(null);
  };
}

export const captionsScreen: TextScreenModule = { id: "captions", mount };

registerTextScreen(captionsScreen);
