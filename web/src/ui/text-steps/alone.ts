/**
 * A journey step opened alone from More actions (E3, params `{ alone: true }`) or from
 * the Captions tab (`{ alone: true, back: "captions" }`): no step bar, no journey Back
 * or secondary button, the footer's Back is "Back to the text" (or "Back to the
 * captions"), and the step's own action ends in the editor instead of going on
 * through the journey. The params travel from step to step while it stays alone
 * (S2 → S2b → S2c, S1 → S1b → S1, S1 → S1c).
 */
import { t } from "../../../../src/i18n/index.js";
import { backToText } from "../text-more.js";
import type { FooterSpec, TextCtx } from "../text-mode.js";

export interface Alone {
  /** Where "Back" leads: the Captions tab of the editor, else the Cut tab. */
  back?: "captions";
  /** S2 opened with this level ("Fit a length": summary). */
  level?: string;
  /** S1b opened from S1 (alone): it goes back there instead of applying its marks itself. */
  from?: "sources";
  /** S3 shown by "Finish and go to the timeline" (the last step): its next button finishes. */
  finish?: boolean;
}

/** The step's params as an "alone" opening, or null when the step is part of the journey. */
export function aloneOf(params?: Record<string, unknown>): Alone | null {
  if (!params?.alone) return null;
  const a: Alone = {};
  if (params.back === "captions") a.back = "captions";
  if (typeof params.level === "string") a.level = params.level;
  if (params.from === "sources") a.from = "sources";
  if (params.finish === true) a.finish = true;
  return a;
}

/** The params that keep the next step alone (plus `extra`). */
export function aloneParams(a: Alone, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { alone: true, ...(a.back ? { back: a.back } : {}), ...(a.level ? { level: a.level } : {}), ...(a.finish ? { finish: true } : {}), ...extra };
}

/** Where the step goes when it is done (or left): the editor, on the tab it came from. */
export function toEditor(ctx: Pick<TextCtx, "go">, a: Alone): void {
  if (a.back === "captions") ctx.go("editor", { tab: "captions" });
  else ctx.go("editor");
}

/** The footer's Back of an alone step: "Back to the text" (`backToText`), or "Back to the captions". */
export function aloneBack(ctx: Pick<TextCtx, "go">, a: Alone, before?: () => void): NonNullable<FooterSpec["back"]> {
  const base = a.back === "captions" ? { label: t("textCaptions.backToCaptions"), onClick: () => toEditor(ctx, a) } : backToText(ctx);
  return before ? { label: base.label, onClick: () => (before(), base.onClick()) } : base;
}
