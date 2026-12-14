/**
 * S0 Start: Automatic or Step by step (docs/TEXT-JOURNEY.md, section 5). Package P8.
 *
 * Shown on entering Text mode when no file on the timeline is transcribed (and from
 * More actions). Two big cards; the default one (Automatic, or Step by step when
 * nothing with audio is on the timeline) has the accent border and Enter starts it.
 * The four chips under the cards only show Automatic's defaults: each opens the
 * step where that default is changed (switching to Step by step there).
 */
import type { TextScreenId } from "../../../../src/core/text-journey.js";
import { sourceRows } from "../../../../src/core/text-journey.js";
import { t, tn } from "../../../../src/i18n/index.js";
import { h } from "../dom.js";
import { inlineIcon } from "../icons.js";
import { registerTextScreen, type TextCtx, type TextScreenModule } from "../text-mode.js";
import { mss, speechSeconds, transcribedSet } from "./sources.js";

/** Starts the Automatic path (S0b): the journey's choices are Automatic's defaults (S0 "Automatic means exactly"). */
export function startAutomatic(ctx: TextCtx): void {
  const j = ctx.journey;
  j.mode = "auto";
  j.level = "standard";
  j.instructions = "";
  j.jumpZoom = true;
  j.review = null;
  j.sources = null;
  ctx.go("auto");
}

/** Switches to Step by step, at a step. */
function steps(ctx: TextCtx, screen: TextScreenId): void {
  ctx.journey.mode = "steps";
  ctx.go(screen);
}

/**
 * The files Automatic works on (S0b): the speech clips already on the timeline, as Sources
 * would start them checked; an untranscribed audio-only file (a music bed) is not one (W1).
 */
export function autoFiles(ctx: TextCtx): string[] {
  const p = ctx.store.project;
  if (!p) return [];
  return sourceRows(p, ctx.store.media ?? {}, transcribedSet(ctx))
    .filter((r) => r.checked && r.onTimeline && r.hasAudio)
    .map((r) => r.assetId);
}

/** Files with audio on the timeline (on tracks that are not muted) and how long their speech lasts. */
export function timelineSpeech(ctx: TextCtx): { files: number; seconds: number } {
  const p = ctx.store.project;
  if (!p) return { files: 0, seconds: 0 };
  const rows = sourceRows(p, ctx.store.media ?? {}, transcribedSet(ctx)).filter((r) => r.onTimeline && r.hasAudio);
  return { files: rows.length, seconds: speechSeconds(p, ctx.store.media) };
}

function mount(host: HTMLElement, ctx: TextCtx): () => void {
  const root = h("div", { class: "tsa tsa-start" });
  host.append(root);
  ctx.setStep(null);
  ctx.setFooter(null);
  ctx.timeline.setRows(["clips", "speech"]);
  ctx.setChips([
    { title: t("textStart.chipAuto"), prompt: t("textStart.chipAuto") },
    { title: t("textStart.chipWhich"), prompt: t("textStart.chipWhich") },
    { title: t("textStart.chipOnlyCaptions"), prompt: t("textStart.chipOnlyCaptions") },
  ]);

  let autoOn = false;
  const paint = () => {
    const sp = timelineSpeech(ctx);
    // Automatic only when S0b would have a file to work on (a music bed alone is not one: W1).
    autoOn = autoFiles(ctx).length > 0;
    const card = (act: string, on: boolean, disabled: boolean, picture: HTMLElement, title: string, desc: string, tip?: string) => {
      const b = h(
        "button",
        { type: "button", class: `tsa-card${on ? " on" : ""}`, "data-act": act, disabled, "aria-pressed": String(on), "data-tip": tip },
        h("span", { class: "tsa-card-pic" }, picture),
        h("span", { class: "tsa-card-title" }, h("span", {}, title), on ? inlineIcon("check", 16) : null),
        h("span", { class: "tsa-card-desc" }, desc),
      );
      return b;
    };
    const autoPic = h("span", { class: "tsa-pic-auto" }, inlineIcon("film", 30), inlineIcon("wand", 34), inlineIcon("caption", 30));
    const stepsPic = h("span", { class: "tsa-pic-steps" }, ...["1", "2", "3"].map((n) => h("span", { class: "tsa-circle" }, n)));
    const auto = card("start-auto", autoOn, !autoOn, autoPic, t("textStart.auto"), t("textStart.autoDesc"), autoOn ? undefined : t("textStart.autoOff"));
    auto.onclick = () => autoOn && startAutomatic(ctx);
    // A disabled button gets no hover: the tooltip goes on a wrapper.
    const autoWrap = h("span", { class: "tsa-card-wrap", "data-tip": autoOn ? undefined : t("textStart.autoOff") }, auto);
    const stp = card("start-steps", !autoOn, false, stepsPic, t("textStart.steps"), t("textStart.stepsDesc"));
    stp.onclick = () => steps(ctx, "sources");
    const chip = (ico: string, label: string, screen: TextScreenId, act: string) => {
      const b = h("button", { type: "button", class: "tsa-chip", "data-act": act, "data-tip": t("textStart.useTip") }, inlineIcon(ico, 14), h("span", {}, label));
      b.onclick = () => steps(ctx, screen);
      return b;
    };
    root.replaceChildren(
      h(
        "div",
        { class: "tsa-start-in" },
        h(
          "div",
          { class: "tsa-start-head" },
          h("h1", {}, t("textStart.title")),
          h("p", {}, sp.files ? tn("textStart.onTimeline", sp.files, { speech: mss(sp.seconds) }) : t("textStart.nothing")),
        ),
        h("div", { class: "tsa-cards" }, autoWrap, stp),
        h(
          "div",
          { class: "tsa-uses" },
          h("div", { class: "tsa-uses-title" }, t("textStart.uses")),
          h(
            "div",
            { class: "tsa-chips" },
            chip("film", t("textStart.useSources"), "sources", "start-use-sources"),
            chip("razor", t("textStart.useCuts"), "cuts", "start-use-cuts"),
            chip("zoomIn", t("textStart.useZoom"), "cuts", "start-use-zoom"),
            chip("caption", t("textStart.useCaptions"), "captions", "start-use-captions"),
          ),
        ),
      ),
    );
  };

  // Enter starts the default card (when nothing else has the focus).
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== "Enter" || e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const a = document.activeElement;
    // A focused control (a button, a field, the chat) does its own Enter.
    if (a && a !== document.body && a !== document.documentElement) return;
    e.preventDefault();
    if (autoOn) startAutomatic(ctx);
    else steps(ctx, "sources");
  };
  document.addEventListener("keydown", onKey);
  const off = ctx.store.on((r) => {
    if (r === "project" || r === "media") paint();
  });
  paint();
  return () => {
    document.removeEventListener("keydown", onKey);
    off();
    root.remove();
  };
}

export const startScreen: TextScreenModule = { id: "start", mount };
registerTextScreen(startScreen);
