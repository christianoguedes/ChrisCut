/** The footer of a step screen (docs/AI-JOURNEY.md 6.4): Next is the next station; the build is on the summary, the last one. */
import { stations, type JourneyDraft } from "../../../../src/core/journey-draft.js";
import { t } from "../../../../src/i18n/index.js";
import type { JourneyCtx } from "./types.js";

function after(d: JourneyDraft, screen: string): string[] {
  const all = stations(d);
  const i = all.indexOf(screen as never);
  return i < 0 ? [] : all.slice(i + 1);
}

export function nextSpec(ctx: JourneyCtx): { label: string; onClick(): void; build?: boolean; disabled?: boolean; act?: string } {
  const d = ctx.draft();
  // A step opened though it is out of the trail goes on to the summary: only the summary builds.
  const to = d.plan ? (after(d, d.screen)[0] ?? "summary") : undefined;
  if (!to || to === "review") {
    const piece = d.plan?.scope === "piece" || d.plan?.kind === "animated";
    const again = d.build?.state === "done";
    return { label: again ? t("journey.rebuild") : piece ? t("journey.build.piece") : t("journey.build"), build: true, onClick: () => void ctx.build(), disabled: !d.script?.beats.length };
  }
  return { label: t(`journey.step.${to}` as "journey.step.text"), onClick: () => ctx.next() };
}
