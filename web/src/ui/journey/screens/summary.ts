/** S8b. Summary: everything decided on one screen, before anything is made; the build starts here (docs/AI-JOURNEY.md 17.0). */
import { isAnimated, shotsOf } from "../../../../../src/core/journey.js";
import { leftOut, value } from "../../../../../src/core/journey-draft.js";
import { t, tn } from "../../../../../src/i18n/index.js";
import { h } from "../../dom.js";
import { inlineIcon } from "../../icons.js";
import { fmtClock } from "../../script-view.js";
import { askInput } from "../ask.js";
import { blockRow, editBlocks, scriptRows, tile } from "../edit-parts.js";
import { registerJourneyScreen } from "../journey-mode.js";
import { nextSpec } from "../step-footer.js";
import type { JourneyCtx } from "../types.js";

function mount(host: { main: HTMLElement; side: HTMLElement }, ctx: JourneyCtx): () => void {
  const { main, side } = host;
  const tiles = h("div", { class: "jm-tiles" });
  const blocks = h("div", { class: "jm-blocks" });
  const left = h("div", { class: "jm-adds" });
  const lines = h("div", { class: "jm-review-lines" });
  main.append(
    h("h1", { class: "jm-h1" }, t("journey.summary.title")),
    tiles,
    h("div", { class: "jm-sec" }, h("div", { class: "jm-small-caps" }, t("journey.summary.decisions")), blocks, left),
    h("div", { class: "jm-sec" }, h("div", { class: "jm-small-caps" }, t("journey.step.script")), lines),
  );
  // The draft as it will be cut, with its captions when they are on.
  if (ctx.project().clips.length) {
    const preview = h("div", { class: "jm-preview" });
    side.append(preview);
    ctx.showPreview(preview, { captions: value(ctx.draft(), "captions.on") === "yes" });
  }
  side.append(h("div", { class: "jm-gap" }), askInput({ placeholder: t("journey.summary.ask"), where: {}, ctx }));

  const paint = () => {
    const d = ctx.draft();
    const s = d.script;
    if (!s || !d.plan) return;
    const animations = s.beats.filter(isAnimated).length;
    const shots = shotsOf(s).length;
    const aspect = value(d, "format.aspect");
    tiles.replaceChildren(
      tile(fmtClock(s.seconds), t("journey.review.length")),
      ...(aspect ? [tile(aspect, t("journey.review.format"))] : []),
      tile(String(shots), tn("journey.review.beats", shots)),
      ...(animations ? [tile(String(animations), tn("journey.review.animations", animations))] : []),
    );
    const fields = new Map(Object.entries(d.fields).map(([id, f]) => [id, f.final]));
    const on = d.plan.steps.filter((x) => x.applicable && value(d, `${x.id}.on`) === "yes").map((x) => x.id);
    const facts = { ...(d.text.cut.length ? { cuts: d.text.cut.length } : {}), ...(d.music.track ? { track: d.music.track.title } : {}) };
    const hidden = new Set(leftOut(d).map((l) => l.id));
    // A step left to ChrisCut opens too: opening it is deciding it.
    blocks.replaceChildren(...editBlocks(on, fields, facts, d.plan.asks).map((b) => blockRow(b, { open: () => (b.screen !== "script" && b.screen !== "request" && hidden.has(b.screen) ? ctx.addStep(b.screen) : ctx.go(b.screen)) })));
    left.replaceChildren(
      ...leftOut(d)
        .filter((l) => l.applicable && !on.includes(l.id))
        .map((l) => {
          const c = h("button", { type: "button", class: "jm-chip dashed", "data-act": "left-out", "data-step": l.id }, inlineIcon("plus", 12), t(`journey.step.${l.id}` as "journey.step.text"));
          c.onclick = () => ctx.addStep(l.id);
          return c;
        }),
    );
    lines.replaceChildren(...scriptRows(s, { edit: (beat) => ctx.reopen("script", beat) }));
    ctx.setFooter({ next: nextSpec(ctx) });
  };
  paint();
  return ctx.onEvent((ev) => {
    if ((ev as { type: string }).type === "journey-draft") paint();
  });
}

registerJourneyScreen({ id: "summary", mount });
