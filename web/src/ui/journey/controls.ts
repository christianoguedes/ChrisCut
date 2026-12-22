/** Small controls of the journey: the segmented control and the switch (docs/AI-JOURNEY.md 3.3). */
import { t } from "../../../../src/i18n/index.js";
import { h } from "../dom.js";
import { inlineIcon } from "../icons.js";

/** A `.seg` radio group: one button per option, `on` marks the value. */
export function seg(options: { value: string; label: string; tip?: string; disabled?: boolean }[], value: string | undefined, pick: (v: string) => void, o: { act?: string; label?: string } = {}): HTMLElement {
  const el = h("div", { class: "seg jm-seg", role: "radiogroup", ...(o.label ? { "aria-label": o.label } : {}) });
  for (const opt of options) {
    const on = opt.value === value;
    const b = h(
      "button",
      {
        type: "button",
        class: on ? "on" : "",
        role: "radio",
        "aria-checked": String(on),
        "data-value": opt.value,
        ...(o.act ? { "data-act": o.act } : {}),
        ...(opt.tip ? { "data-tip": opt.tip } : {}),
        disabled: !!opt.disabled,
      },
      opt.label,
    );
    b.onclick = () => {
      if (!on) pick(opt.value);
    };
    el.append(b);
  }
  return el;
}

/** A switch (role="switch"), `on` when checked. */
export function switchEl(on: boolean, set: (on: boolean) => void, o: { act?: string; label: string; tip?: string; disabled?: boolean }): HTMLButtonElement {
  const b = h("button", {
    type: "button",
    class: `jm-sw${on ? " on" : ""}`,
    role: "switch",
    "aria-checked": String(on),
    "aria-label": o.label,
    ...(o.act ? { "data-act": o.act } : {}),
    ...(o.tip ? { "data-tip": o.tip } : {}),
    disabled: !!o.disabled,
  }) as HTMLButtonElement;
  b.append(h("span", { class: "jm-sw-knob" }));
  b.onclick = (e) => {
    e.stopPropagation();
    set(!on);
  };
  return b;
}

/** What says a row of a list is picked by a click: "Choose", or "Chosen" on the one in use. The row itself takes the click. */
export function chosenMark(on: boolean, act: string): HTMLElement {
  return on ? h("span", { class: "jm-chosen", "data-act": `${act}n` }, inlineIcon("check", 12), t("journey.chosen")) : h("span", { class: "btn sm jm-choose", "data-act": act }, t("journey.choose"));
}
