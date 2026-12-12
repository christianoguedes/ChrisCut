/**
 * A field for a secret (API key, token): typed or pasted like any field, with a
 * paste button and an eye that shows / hides what was typed, both inside it.
 */
import { t } from "../../../src/i18n/index.js";
import { h } from "./dom.js";
import { iconButton, setIcon } from "./icons.js";

/** Wraps `input` (a password field) with its paste and show buttons; returns the wrapper. */
export function secretField(input: HTMLInputElement): HTMLSpanElement {
  input.type = "password";
  input.classList.add("secret-input");
  const fire = () => input.dispatchEvent(new Event("input", { bubbles: true }));
  const paste = iconButton("paste", t("common.paste"), async () => {
    input.focus();
    let text = "";
    try {
      text = await navigator.clipboard.readText();
    } catch {
      // No clipboard access here: the browser's own paste into the focused field.
      document.execCommand("paste");
      return;
    }
    if (!text) return;
    input.value = text.trim();
    fire();
  }, { cls: "flat secret-btn", data: { act: "paste" } });
  const eye = iconButton("eye", t("common.showSecret"), () => {
    const shown = input.type === "text";
    input.type = shown ? "password" : "text";
    setIcon(eye, shown ? "eye" : "eyeOff");
    eye.dataset.tip = shown ? t("common.showSecret") : t("common.hideSecret");
    eye.setAttribute("aria-label", eye.dataset.tip);
    input.focus();
  }, { cls: "flat secret-btn", data: { act: "reveal" } });
  return h("span", { class: "secret" }, input, h("span", { class: "secret-btns" }, paste, eye));
}
