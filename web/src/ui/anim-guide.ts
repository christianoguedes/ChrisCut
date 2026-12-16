/**
 * The animation guide inside the assistant panel ("Create animation" on the
 * timeline's toolbar), in a card like auto edit's: what an animation is, then sections
 * that open, each with options to mark. What is marked shows as tags over the
 * message box and goes with the next message as hints for the model
 * (`ChatContext.guide`); nothing is required. The catalog and its rules are in
 * `src/core/anim-guide.ts`; this file only draws them.
 */
import { GUIDE_SECTIONS, NARRATION, guideIsEmpty, guideTags, toggleGuide, type GuidePicks, type GuideSection } from "../../../src/core/anim-guide.js";
import { t, type MessageKey } from "../../../src/i18n/index.js";
import { h } from "./dom.js";
import { iconButton, inlineIcon } from "./icons.js";

export interface AnimGuideEnv {
  /** Why an option cannot be marked now (no marked range, no ElevenLabs key…): true stops the click. */
  blocked(section: string, option: string): Promise<boolean>;
  /** The marked options changed. */
  changed(): void;
  close(): void;
}

const label = (section: string, option: string): string => t(`animGuide.o.${section}.${option}` as MessageKey);

/** The tags of a sent message's options (the person's bubble). */
export function guideTagsEl(picks: GuidePicks): HTMLElement {
  return h("div", { class: "msg-tags" }, ...guideTags(picks).map(([s, o]) => h("span", { class: "guide-tag" }, label(s, o))));
}

export class AnimGuide {
  /** The sections, in place of the conversation while open. */
  readonly panel = h("div", { class: "chat-guide", hidden: true });
  /** The marked options, over the message box. */
  readonly tags = h("div", { class: "chat-guide-tags", hidden: true });
  private marked: GuidePicks = {};
  /** The section that is open (one at a time). */
  private open = GUIDE_SECTIONS[0]!.id;

  constructor(private readonly env: AnimGuideEnv) {
    this.render();
  }

  get picks(): GuidePicks {
    return this.marked;
  }
  set picks(p: GuidePicks) {
    this.marked = p;
    this.render();
  }

  /** A fresh guide: nothing marked, the first section open. */
  reset(): void {
    this.open = GUIDE_SECTIONS[0]!.id;
    this.picks = {};
  }

  private async toggle(section: string, option: string): Promise<void> {
    const marking = !this.marked[section]?.includes(option);
    if (marking && (await this.env.blocked(section, option))) return;
    this.marked = toggleGuide(this.marked, section, option);
    this.render();
    this.env.changed();
  }

  private section(s: GuideSection): HTMLElement {
    const cur = this.marked[s.id] ?? [];
    const open = this.open === s.id;
    const head = h(
      "button",
      {
        class: "guide-sec-head",
        type: "button",
        "aria-expanded": String(open),
        onclick: () => {
          this.open = open ? "" : s.id;
          this.render();
        },
      },
      h("span", { class: "t" }, t(`animGuide.s.${s.id}` as MessageKey)),
      h("span", { class: `sum${cur.length ? " on" : ""}` }, cur.length ? cur.map((o) => label(s.id, o)).join(", ") : t(s.id === "sound" ? "animGuide.off" : "animGuide.auto")),
      inlineIcon(open ? "up" : "down", 12),
    );
    if (!open) return h("div", { class: "guide-sec", "data-sec": s.id }, head);
    const groups = s.groups
      .filter((g) => !g.needs || cur.includes(g.needs))
      .map((g) =>
        h(
          "div",
          { class: "guide-group" },
          g.id ? h("span", { class: "guide-group-name" }, t(`animGuide.g.${s.id}.${g.id}` as MessageKey)) : null,
          h(
            "div",
            { class: "guide-opts" },
            ...g.options.map((o) =>
              h(
                "button",
                {
                  class: `guide-opt${cur.includes(o) ? " on" : ""}`,
                  type: "button",
                  "data-opt": o,
                  "aria-pressed": String(cur.includes(o)),
                  ...(o === NARRATION ? { "data-tip": t("animGuide.narrationTip") } : {}),
                  onclick: () => void this.toggle(s.id, o),
                },
                label(s.id, o),
              ),
            ),
          ),
        ),
      );
    return h("div", { class: "guide-sec open", "data-sec": s.id }, head, h("div", { class: "guide-sec-body" }, ...groups));
  }

  private render(): void {
    this.panel.replaceChildren(
      h(
        "div",
        { class: "guide-head" },
        h("span", { class: "guide-title" }, inlineIcon("motion", 15), t("animGuide.create")),
        h("span", { class: "guide-info", "data-tip": t("animGuide.chipTip") }, inlineIcon("info", 13)),
        h("span", { class: "spacer" }),
        iconButton("close", t("animGuide.close"), () => this.env.close(), { cls: "sm flat", data: { act: "guide-close" } }),
      ),
      h("p", { class: "guide-explain" }, t("animGuide.explain")),
      ...GUIDE_SECTIONS.map((s) => this.section(s)),
    );
    this.tags.hidden = guideIsEmpty(this.marked);
    this.tags.replaceChildren(
      ...guideTags(this.marked).map(([s, o]) =>
        h(
          "span",
          { class: "chat-file guide-tag", "data-guide": `${s}.${o}` },
          h("span", { class: "n" }, label(s, o)),
          iconButton("close", t("animGuide.remove"), () => void this.toggle(s, o), { cls: "sm flat" }),
        ),
      ),
    );
  }
}
