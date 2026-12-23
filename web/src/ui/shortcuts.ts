/**
 * Keyboard shortcuts (inspired by Premiere Pro's defaults) and the help panel
 * listing them. The dispatch itself lives in main.ts; this table is what the
 * help panel (?) shows, so keep both in sync.
 */
import { icon } from "./icons.js";
import { h } from "./dom.js";
import { t } from "../../../src/i18n/index.js";
export interface ShortcutGroup {
  title: string;
  items: [keys: string, what: string][];
}

export const SHORTCUTS: ShortcutGroup[] = [
  {
    title: t("shortcuts.playback"),
    items: [
      [t("shortcuts.keySpace"), t("shortcuts.playPause")],
      ["L", t("shortcuts.playFwd")],
      ["J", t("shortcuts.playBack")],
      ["K", t("chat.stop")],
      ["← / →", t("shortcuts.frame")],
      ["Shift + ← / →", t("shortcuts.frame5")],
      ["↑ / ↓", t("shortcuts.editPoint")],
      ["Home / End", t("shortcuts.startEnd")],
    ],
  },
  {
    title: t("shortcuts.marks"),
    items: [
      ["I / O", t("shortcuts.markInOut")],
      ["Shift + I / O", t("shortcuts.goInOut")],
      ["Ctrl + Shift + Space", t("timeline.playRange")],
      ["Ctrl + Shift + X", t("shortcuts.clearInOut")],
    ],
  },
  {
    title: t("shortcuts.tools"),
    items: [
      ["V", t("shortcuts.select")],
      ["C", t("shortcuts.razor")],
      ["S", t("shortcuts.snap")],
      [t("shortcuts.keyAltDrag"), t("shortcuts.noSnap")],
      [t("shortcuts.keyAltDragClip"), t("shortcuts.dupDrag")],
      // Dispatched by main.ts (puts the keys in the field) and FootageSearch (ui/footage-search.ts: the field's own keys).
      ["Ctrl + F", t("footageUi.shortcut")],
      ["↑ / ↓ / Enter", t("footageUi.shortcutWalk")],
    ],
  },
  {
    title: t("shortcuts.editing"),
    items: [
      ["Ctrl + K", t("shortcuts.cut")],
      ["Ctrl + Shift + K", t("shortcuts.cutAll")],
      ["Ctrl + D", t("shortcuts.dissolve")],
      ["Delete", t("shortcuts.delete")],
      ["Shift + Delete", t("shortcuts.rippleDelete")],
      ["Q / W", t("shortcuts.rippleTrim")],
      ["Alt + ← / →", t("shortcuts.nudge")],
      ["Ctrl + C / X / V", t("shortcuts.clipboard")],
      ["Ctrl + Shift + D", t("shortcuts.duplicate")],
      ["Shift + H", t("shortcuts.flipH")],
      ["Shift + V", t("shortcuts.flipV")],
      ["Shift + F", t("shortcuts.freeze")],
      ["Ctrl + A", t("shortcuts.selectAll")],
      [t("shortcuts.keyCtrlClick"), t("shortcuts.groupToggle")],
      ["Ctrl + Z", t("shortcuts.undo")],
      ["Ctrl + Shift + Z / Ctrl + Y", t("shortcuts.redo")],
    ],
  },
  {
    title: "Keyframes",
    items: [
      ["Alt + K", t("shortcuts.kfToggle")],
      ["[ / ]", t("shortcuts.kfNav")],
    ],
  },
  {
    // Dispatched by PreviewHandles (ui/handles.ts) and, in the sequence editor, SeqCrop (ui/seq-crop.ts): dblclick and a capture-phase keydown while cropping.
    title: t("shortcuts.cropMode"),
    items: [
      [t("shortcuts.keyDblClickPreview"), t("shortcuts.cropEnter")],
      ["Enter", t("shortcuts.cropDone")],
      ["Esc", t("shortcuts.cropCancel")],
    ],
  },
  {
    // Dispatched by SequenceEditor.handleKey (ui/sequence.ts), called first from main.ts.
    title: t("shortcuts.sequence"),
    items: [
      [t("shortcuts.keyDblClick"), t("shortcuts.openSeq")],
      ["Esc", t("shortcuts.seqEsc")],
      ["Delete", t("shortcuts.seqDelete")],
      ["[ / ]", t("shortcuts.seqKfNav")],
      [t("shortcuts.keySeqPlayback"), t("shortcuts.seqPlayback")],
      ["E", t("shortcuts.seqCode")],
      [t("shortcuts.keyCtrlSCode"), t("shortcuts.codeSave")],
      [t("shortcuts.keyCtrlFCode"), t("shortcuts.codeFind")],
      [t("shortcuts.keyCtrlZCode"), t("shortcuts.codeUndo")],
    ],
  },
  {
    title: t("shortcuts.view"),
    items: [
      ["= / −", t("shortcuts.zoom")],
      [t("shortcuts.keyWheel"), t("shortcuts.wheelZoom")],
      [t("shortcuts.keyAltWheel"), t("shortcuts.trackHeight")],
      ["\\", t("shortcuts.fit")],
      ["Ctrl + S", t("shortcuts.saveNow")],
      ["Ctrl + M", t("shortcuts.render")],
      ["Ctrl + .", t("shortcuts.chat")],
      ["P", t("markup.button")],
      ["? ", t("shortcuts.list")],
      ["Esc", t("shortcuts.cancel")],
    ],
  },
  {
    // Dispatched by TextScreen.handleKey (ui/text-screen.ts), called first from main.ts; T and Esc are in main.ts
    // (Text mode: Esc only closes menus and popovers, it does not leave the mode).
    title: t("script.tab"),
    items: [
      ["T", t("textShell.keyToggle")],
      ["Esc", t("textShell.keyEsc")],
      ["← / →", t("shortcuts.textWordMove")],
      [t("shortcuts.keyTextDblClick"), t("shortcuts.textSelectWord")],
      [t("shortcuts.keyTextTripleClick"), t("shortcuts.textSelectPara")],
      [t("shortcuts.keyDragShift"), t("shortcuts.words")],
      ["Shift + ← / → / ↑ / ↓", t("shortcuts.textSelectKeys")],
      ["Ctrl + A", t("shortcuts.textSelectAll")],
      [t("shortcuts.keyCtrlClick"), t("shortcuts.scriptAdd")],
      [t("shortcuts.keyDragTag"), t("shortcuts.scriptMoveBlock")],
      ["Delete / Backspace", t("shortcuts.scriptDelete")],
      ["Ctrl + C / Ctrl + X / Ctrl + V", t("shortcuts.scriptClipboard")],
      [t("shortcuts.keyDblClickF2"), t("shortcuts.textCorrect")],
      ["Enter", t("shortcuts.textBreak")],
      ["Ctrl + F", t("shortcuts.scriptFind")],
      ["Ctrl + H", t("shortcuts.textReplace")],
    ],
  },
  {
    // Dispatched by JourneyMode.handleKey (ui/journey/journey-mode.ts), called first from main.ts; Alt + ↑ / ↓ by the
    // script screen's rows (ui/journey/screens/script.ts). Space and "?" still work; the timeline's keys wait.
    title: t("journey.title"),
    items: [
      ["Ctrl + Enter", t("journey.key.next")],
      ["Ctrl + Z / Ctrl + Y", t("journey.key.undo")],
      ["Alt + ↑ / ↓", t("journey.key.move")],
    ],
  },
];

const IS_MAC = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

/** One key combination as chips: "Ctrl + Shift + ← / →" → [Ctrl] [Shift] [←]/[→] (⌘ ⇧ on the Mac). */
function keysEl(keys: string): HTMLElement {
  const out = h("span", { class: "sc-keys" });
  const mac = (k: string) => (IS_MAC ? k.replace(/\bCtrl\b/g, "⌘").replace(/\bAlt\b/g, "⌥").replace(/\bShift\b/g, "⇧") : k);
  // "Ctrl + Shift + Z / Ctrl + Y": alternatives of whole combinations.
  const combos = keys.trim().split(/ \/ (?=\S+ \+ )/);
  combos.forEach((combo, ci) => {
    if (ci) out.append(h("span", { class: "sc-or" }, "/"));
    combo.split(" + ").forEach((part, pi) => {
      if (pi) out.append(h("span", { class: "sc-plus" }, "+"));
      const alts = part.split(" / ");
      alts.forEach((a, ai) => {
        if (ai) out.append(h("span", { class: "sc-or" }, "/"));
        const label = mac(a.trim());
        // Short tokens are keys; longer ones ("double click on an animation", "drag") are words.
        out.append(label.length <= 6 || /^[A-Z][a-z]+$/.test(label) && label.length <= 9 ? h("kbd", {}, label) : h("span", { class: "sc-word" }, label));
      });
    });
  });
  return out;
}

/** Opens (or closes) the shortcuts dialog: categories on the left, search across all of them. */
export function toggleShortcutsHelp(): void {
  let d = document.getElementById("shortcuts") as HTMLDialogElement | null;
  if (!d) {
    const dlg = (d = document.createElement("dialog"));
    dlg.id = "shortcuts";
    dlg.className = "shortcuts";
    let current = 0;
    const search = h("input", { type: "search", class: "sc-search", placeholder: t("shortcuts.search"), "aria-label": t("shortcuts.search") });
    const nav = h("nav", { class: "sc-nav" });
    const list = h("div", { class: "sc-list" });
    const row = ([k, w]: [string, string]) => h("div", { class: "sc-row" }, h("span", { class: "sc-what" }, w), keysEl(k));
    const render = () => {
      const q = search.value.trim().toLowerCase();
      nav.replaceChildren(
        ...SHORTCUTS.map((g, i) =>
          h("button", { class: `sc-cat${!q && i === current ? " on" : ""}`, onclick: () => ((current = i), (search.value = ""), render()) }, g.title, h("span", { class: "n" }, String(g.items.length))),
        ),
      );
      if (!q) {
        const g = SHORTCUTS[current];
        list.replaceChildren(h("h3", {}, g.title), ...g.items.map(row));
        return;
      }
      const found = SHORTCUTS.map((g) => ({ g, items: g.items.filter(([k, w]) => `${k} ${w}`.toLowerCase().includes(q)) })).filter((x) => x.items.length);
      list.replaceChildren(
        ...(found.length ? found.flatMap(({ g, items }) => [h("h3", {}, g.title), ...items.map(row)]) : [h("p", { class: "sc-none" }, t("shortcuts.none"))]),
      );
    };
    search.addEventListener("input", render);
    const close = h("button", { class: "ib flat x", "data-tip": t("common.close"), "data-key": "Esc", "aria-label": t("common.close") });
    close.innerHTML = icon("close");
    close.onclick = () => dlg.close();
    dlg.append(
      h("header", {}, h("h2", {}, t("shortcuts.title")), search, close),
      h("div", { class: "sc-body" }, nav, list),
      h("footer", { class: "sc-foot" }, t("shortcuts.footer")),
    );
    dlg.addEventListener("click", (e) => e.target === dlg && dlg.close());
    // "?" again closes it (keys inside the dialog don't reach the editor's shortcuts).
    dlg.addEventListener("keydown", (e) => {
      if (e.target === search) return;
      if (isHelpKey(e)) {
        e.preventDefault();
        dlg.close();
      } else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey && e.key !== " ") search.focus(); // typing searches
    });
    dlg.addEventListener("close", () => {
      search.value = "";
      render();
    });
    render();
    document.body.appendChild(dlg);
  }
  if (d.open) d.close();
  else {
    d.showModal();
    // Focus on the dialog itself, not the search: "?" again closes it, typing a letter searches.
    d.querySelector<HTMLElement>(".sc-cat.on")?.focus();
  }
}

/** "?" on any layout: Shift + / (US), the ABNT2 key, or AltGr + W on Brazilian keyboards without it. */
export function isHelpKey(e: KeyboardEvent): boolean {
  return e.key === "?";
}
