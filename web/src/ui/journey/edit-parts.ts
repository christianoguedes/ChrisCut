/** The edit's decisions and lines as rows: the same on the summary, before the build, and on the result, after it (docs/AI-JOURNEY.md 17.0, 18). */
import { beatStarts } from "../../../../src/core/journey-draft.js";
import { fieldDef, type DirectorScript, type PlanAsk, type StepId } from "../../../../src/core/journey.js";
import { t, tn } from "../../../../src/i18n/index.js";
import { h } from "../dom.js";
import { iconButton, inlineIcon } from "../icons.js";
import { fmtClock } from "../script-view.js";
import { valueLabel } from "./source-mark.js";
import { typeTag } from "./screens/script.js";

export const STEP_ICON: Record<StepId, string> = { text: "textLines", framing: "target", narration: "volume", music: "audio", captions: "textLines" };

/** What the fields do not say: how many cuts, the track's name. */
export interface StepFacts {
  cuts?: number;
  track?: string;
}

/** The decided values of a step, as labels ("19 cuts · Summary · up to 60 s"). */
export function stepValues(step: StepId, fields: ReadonlyMap<string, string>, facts: StepFacts = {}): string {
  const v = (f: string) => fields.get(f);
  const lab = (f: string) => valueLabel(f, v(f));
  switch (step) {
    case "text":
      return [facts.cuts !== undefined ? tn("journey.text.cuts", facts.cuts) : "", lab("text.level"), v("duration") ? lab("duration") : ""].filter(Boolean).join(" · ");
    case "framing":
      return [lab("framing.follow"), lab("framing.framing")].filter(Boolean).join(" · ");
    case "narration":
      return [lab("narration.model"), v("narration.speed") ? `${Number(v("narration.speed"))}×` : ""].filter(Boolean).join(" · ");
    case "music":
      return [facts.track ?? lab("music.mood"), lab("music.level"), v("music.duck") === "yes" ? t("journey.whole.ducked") : ""].filter(Boolean).join(" · ");
    case "captions":
      return [lab("captions.what"), v("captions.lines") ? lab("captions.lines") : "", v("captions.language") && v("captions.language") !== "spoken" ? v("captions.language")! : ""].filter(Boolean).join(" · ");
  }
}

export interface EditBlock {
  /** A step, or the field of a decision of the whole video. */
  id: string;
  icon: string;
  name: string;
  values: string;
  fields: string[];
  screen: "script" | "request" | StepId;
}

const WHOLE = [
  ["animations.on", "motion", "animations"],
  ["broll.on", "image", "broll"],
  ["voice.improve", "audio", "voice"],
  ["sounds.on", "audio", "sounds"],
  ["cuts.pace", "film", "pace"],
] as const;

/** One block per step that is on, then one per decision of the whole video. */
export function editBlocks(steps: readonly StepId[], fields: ReadonlyMap<string, string>, facts: StepFacts = {}, asks: readonly PlanAsk[] = []): EditBlock[] {
  const out: EditBlock[] = steps.map((s) => ({
    id: s,
    icon: STEP_ICON[s],
    name: t(`journey.step.${s}` as "journey.step.text"),
    values: stepValues(s, fields, facts),
    fields: [...fields.keys()].filter((x) => x.startsWith(`${s}.`)),
    screen: s,
  }));
  for (const [id, icon, name] of WHOLE) {
    const v = fields.get(id);
    if (v === undefined || !fieldDef(id)) continue;
    const values =
      id === "animations.on" && v === "yes" && fields.get("animations.style")
        ? fields.get("animations.style")!
        : id === "voice.improve"
          ? t(v === "yes" ? "journey.whole.voiceClean" : "journey.whole.voiceAsIs")
          : id === "sounds.on"
            ? t(v === "yes" ? "journey.whole.withSounds" : "journey.whole.noSounds")
            : valueLabel(id, v);
    out.push({ id, icon, name: t(`journey.whole.${name}` as "journey.whole.cuts"), values, fields: [id], screen: "script" });
  }
  // What was asked beyond the editor's own settings ("logo in the corner").
  if (asks.length) out.push({ id: "asks", icon: "sparkle", name: t("journey.whole.asks"), values: asks.map((a) => a.label).join(" · "), fields: [], screen: "request" });
  return out;
}

/** A block as a row: its icon, name and value; a click opens where it is decided. */
export function blockRow(b: EditBlock, o: { open?(): void; warn?: string; extra?: HTMLElement[] } = {}): HTMLElement {
  const el = h(
    o.open ? "button" : "div",
    { ...(o.open ? { type: "button" } : {}), class: `jm-done${o.warn ? " warn" : ""}`, "data-act": "done-block", ...(b.id.includes(".") ? { "data-field": b.id } : { "data-step": b.id }) },
    inlineIcon(b.icon, 15),
    h("span", { class: "jm-done-n" }, b.name),
    h("span", { class: "jm-done-v" }, b.values),
    ...(o.warn ? [h("span", { class: "jm-done-warn", "data-tip": o.warn }, inlineIcon("warning", 14))] : []),
    ...(o.open ? [h("span", { class: "jm-done-go" }, inlineIcon("pencil", 13))] : []),
  );
  if (o.open) el.onclick = o.open;
  return h("div", { class: "jm-done-wrap" }, el, ...(o.extra ?? []));
}

/** The script's lines, one row each; `edit` opens one in the script. `done` marks them as made. */
export function scriptRows(s: DirectorScript, o: { edit?(beat: string): void; done?: boolean } = {}): HTMLElement[] {
  const starts = beatStarts(s);
  return s.beats.map((b, i) => {
    const row = h(
      "div",
      { class: "jm-rline", "data-beat": b.id },
      h("span", { class: "jm-num" }, String(i + 1)),
      h("span", { class: "jm-muted jm-rline-t" }, fmtClock(starts[i])),
      typeTag(b),
      h("span", { class: "jm-rline-b" }, h("b", {}, b.title), ...(b.screen ? [h("span", { class: "jm-screen" }, b.screen)] : [])),
      ...(o.done ? [h("span", { class: "jm-rline-ok" }, inlineIcon("check", 13))] : []),
    );
    if (o.edit) row.append(iconButton("pencil", t("journey.review.change"), () => o.edit!(b.id), { cls: "sm flat", data: { act: "line-edit", beat: b.id } }));
    return row;
  });
}

/** One number of the edit: its value over its name. */
export function tile(value: string, name: string): HTMLElement {
  return h("div", { class: "jm-tile" }, h("b", { class: "jm-num" }, value), h("span", { class: "jm-muted" }, name));
}
