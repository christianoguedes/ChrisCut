/**
 * The transcription engine choice, self-contained so any screen that starts a
 * transcription can use it:
 *
 *   import { chooseEngine } from "./transcribe-engine.js";
 *   const engines = await api.transcribeEngines();          // GET /api/transcribe/engines
 *   const engine = await chooseEngine(host, engines, { openSettings });
 *   if (engine) await api.transcribe(assetId, { engine });  // "elevenlabs" | "local"
 *
 * `chooseEngine(host, engines, o?)` renders into `host` (its children are
 * replaced) and resolves:
 *   - with "elevenlabs" or "local" when the person confirms ("Transcribe");
 *   - with null when they go to Settings instead (the warning's button when
 *     NEITHER engine is ready, a card of an engine that is not ready, or the
 *     gear). `o.openSettings` is called then; without it, Settings opens at the
 *     Transcription section (`openTranscriptionSettings`), and `o.onSettingsClosed`
 *     runs when it closes (e.g. to call chooseEngine again with fresh engines).
 *
 * Two cards: ☁ Online · ElevenLabs and 💻 Local · Whisper, with short
 * tooltips. The choice is remembered (localStorage); the preselected card is
 * the remembered one if it is ready, else the default of Settings if ready,
 * else whichever is ready. Lower level: `engineChooser()` (the element, with
 * callbacks) and `preferredEngine()`.
 */
import type { TranscribeEngine, TranscribeEngines } from "../../../src/server/types.js";
import { h } from "./dom.js";
import { iconButton, inlineIcon } from "./icons.js";
import { openSettings } from "./settings.js";
import { t } from "../../../src/i18n/index.js";

export type { TranscribeEngine, TranscribeEngines };

const STORE_KEY = "chriscut.transcribeEngine";

function remembered(): TranscribeEngine | null {
  try {
    const v = localStorage.getItem(STORE_KEY);
    return v === "elevenlabs" || v === "local" ? v : null;
  } catch {
    return null;
  }
}

/** Remembers the engine the person chose (the next choice starts there). */
export function rememberEngine(engine: TranscribeEngine): void {
  try {
    localStorage.setItem(STORE_KEY, engine);
  } catch {
    /* private mode */
  }
}

/** The engine to preselect: remembered → Settings' default → any ready one; null when none is ready. */
export function preferredEngine(engines: TranscribeEngines): TranscribeEngine | null {
  const ready = (e: TranscribeEngine | null): e is TranscribeEngine => !!e && engines[e];
  for (const e of [remembered(), engines.default, "elevenlabs", "local"] as const) if (ready(e)) return e;
  return null;
}

/** Settings at the Transcription section; `onClose` runs when the dialog closes. */
export function openTranscriptionSettings(message: (text: string, kind?: "error" | "warn" | "info") => void, onClose?: () => void): Promise<void> {
  return openSettings(message, undefined, { section: "transcricao", onClose });
}

/**
 * The chooser element. `onChoose` gets the confirmed engine; `onSettings` runs
 * when the person goes to Settings (nothing ready, or a card that is not ready).
 */
export function engineChooser(engines: TranscribeEngines, o: { onChoose: (e: TranscribeEngine) => void; onSettings: () => void }): HTMLElement {
  const pick = preferredEngine(engines);
  if (!pick) {
    return h(
      "div",
      { class: "te-choose te-none", role: "alert" },
      h("p", { class: "te-warn" }, inlineIcon("warning", 16), h("span", {}, t("whisper.none"))),
      h("button", { type: "button", class: "btn primary te-settings", onclick: () => o.onSettings() }, t("transcription.openSettings")),
    );
  }
  let current: TranscribeEngine = pick;
  const card = (engine: TranscribeEngine, ico: string, title: string, tip: string, offTip: string) => {
    const ready = engines[engine];
    const body = [h("span", { class: "set-choice-ico" }, inlineIcon(ico, 22)), h("span", { class: "set-choice-text" }, h("b", {}, title))];
    if (!ready) {
      // Not ready: no radio; the card leads to Settings, where it is set up.
      const el = h("div", { class: "set-choice te-card off", role: "button", tabindex: 0, "data-engine": engine, "data-tip": offTip }, ...body);
      el.onclick = () => o.onSettings();
      el.onkeydown = (e) => {
        if (e.key === "Enter" || e.key === " ") (e.preventDefault(), o.onSettings());
      };
      return el;
    }
    const input = h("input", { type: "radio", name: "te-engine", value: engine, checked: engine === pick });
    const el = h("label", { class: `set-choice te-card${engine === pick ? " on" : ""}`, "data-engine": engine, "data-tip": tip }, input, ...body);
    input.onchange = () => {
      if (!input.checked) return;
      current = engine;
      for (const c of cards.querySelectorAll<HTMLElement>(".te-card")) c.classList.toggle("on", c.dataset.engine === engine);
    };
    return el;
  };
  const cards = h(
    "div",
    { class: "set-choices te-cards", role: "radiogroup", "aria-label": t("whisper.chooseTitle") },
    card("elevenlabs", "cloud", t("whisper.engineEleven"), t("whisper.elevenTip"), t("whisper.elevenOff")),
    card("local", "laptop", t("whisper.engineLocal"), t("whisper.localCardTip"), t("whisper.localOff")),
  );
  return h(
    "div",
    { class: "te-choose" },
    h("div", { class: "te-head" }, h("b", {}, t("whisper.chooseTitle")), h("span", { class: "spacer" }), iconButton("settings", t("transcription.openSettings"), () => o.onSettings(), { cls: "sm flat te-gear" })),
    cards,
    h(
      "button",
      {
        type: "button",
        class: "btn primary te-go",
        onclick: () => {
          rememberEngine(current);
          o.onChoose(current);
        },
      },
      t("whisper.go"),
    ),
  );
}

/** Shows the choice in `host` and resolves with the engine, or null when the person goes to Settings (see the header). */
export function chooseEngine(
  host: HTMLElement,
  engines: TranscribeEngines,
  o: { openSettings?: () => void; onSettingsClosed?: () => void; message?: (text: string, kind?: "error" | "warn" | "info") => void } = {},
): Promise<TranscribeEngine | null> {
  return new Promise((resolve) => {
    host.replaceChildren(
      engineChooser(engines, {
        onChoose: (e) => resolve(e),
        onSettings: () => {
          resolve(null);
          if (o.openSettings) o.openSettings();
          else void openTranscriptionSettings(o.message ?? (() => {}), o.onSettingsClosed);
        },
      }),
    );
  });
}
