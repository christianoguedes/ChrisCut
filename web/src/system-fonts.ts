/**
 * The fonts a caption can use: the one that comes with the editor (Work Sans)
 * and every font installed on this computer (Local Font Access API, available
 * in the app's Chromium; in a browser that does not offer it, a short list of
 * common ones). The render runs on the same computer, so a system font looks
 * the same there.
 */
import { h } from "./ui/dom.js";
import { inlineIcon } from "./ui/icons.js";

const BUNDLED = ["Work Sans"];
const COMMON = ["Inter", "Arial", "Helvetica", "Roboto", "Montserrat", "Open Sans", "Poppins", "Segoe UI", "Verdana", "Impact"];

let cache: Promise<string[]> | null = null;
/** The list came from this computer (not the short common one). */
let local = false;

/**
 * Font families, bundled first, then the system's in alphabetical order.
 * The browser may only grant the font list after a click: until it does, the
 * common list is returned and the next call (e.g. from a click) asks again.
 */
export function systemFonts(): Promise<string[]> {
  if (cache) return cache;
  const ask = (async () => {
    const q = (window as unknown as { queryLocalFonts?: () => Promise<{ family: string }[]> }).queryLocalFonts;
    let families: string[] = [];
    if (q) {
      try {
        families = (await q.call(window)).map((f) => f.family);
      } catch {
        // Permission refused, no click yet, or not available here: the common list below.
      }
    }
    if (families.length) local = true;
    else families = COMMON;
    const uniq = [...new Set(families)].filter((f) => !BUNDLED.includes(f)).sort((a, b) => a.localeCompare(b));
    return [...BUNDLED, ...uniq];
  })();
  // Only this computer's list is kept: the common one is asked for again next time.
  void ask.then(() => {
    if (local) cache = ask;
  });
  return ask;
}

/** A font field: type or pick from the list (filled as soon as the fonts are known). */
export function fontInput(value: string, onChange: (family: string) => void, o: { cls?: string } = {}): HTMLElement {
  const id = `fonts-${Math.random().toString(36).slice(2, 8)}`;
  const list = h("datalist", { id });
  const input = h("input", { type: "text", value, list: id, class: o.cls ?? "", spellcheck: false, autocomplete: "off" });
  // The family shown in its own face helps choose.
  input.style.fontFamily = `"${value}", sans-serif`;
  input.addEventListener("change", () => {
    const v = input.value.trim();
    if (!v) return;
    input.style.fontFamily = `"${v}", sans-serif`;
    onChange(v);
  });
  const fill = () => void systemFonts().then((fonts) => list.replaceChildren(...fonts.map((f) => h("option", { value: f }))));
  fill();
  // A click is what lets the browser hand over this computer's fonts: ask again then.
  input.addEventListener("pointerdown", () => {
    if (!local) fill();
  });
  return h("span", { class: "font-input" }, input, list);
}

const RECENT_KEY = "chrisCut.recentFonts";

/** The fonts picked last (most recent first), kept in this browser. */
export function recentFonts(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]") as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").slice(0, 5) : [];
  } catch {
    return [];
  }
}

function rememberFont(family: string): void {
  localStorage.setItem(RECENT_KEY, JSON.stringify([family, ...recentFonts().filter((f) => f !== family)].slice(0, 5)));
}

/**
 * A font menu: a search field, then the recent fonts, this computer's and the
 * editor's own. Like Photoshop, each row has its name in the interface's font and a
 * sample in the font itself, loaded only when the row scrolls into view (hundreds
 * of fonts at once would stall and draw half-loaded glyphs). `pick` gets the family.
 * `o.sample`: the text each row shows in its font (the caption's own text;
 * default "Abc"), with a check on the current font; `o.preview(family | null)`
 * while the pointer is over a row (null when it leaves the list).
 */
export function fontPicker(
  current: string,
  pick: (family: string) => void,
  labels: { search: string; recent: string; system: string; bundled: string },
  o: { sample?: string; preview?: (family: string | null) => void } = {},
): HTMLElement {
  const search = h("input", { type: "search", class: "fp-search", placeholder: labels.search, spellcheck: false, autocomplete: "off" });
  const list = h("div", { class: "fp-list", role: "listbox" });
  let all: string[] = [];
  const seen = new IntersectionObserver(
    (entries) => {
      for (const en of entries) {
        if (!en.isIntersecting) continue;
        const s = en.target as HTMLElement;
        s.style.fontFamily = `"${s.dataset.sample}", sans-serif`;
        seen.unobserve(s);
      }
    },
    { root: list, rootMargin: "120px 0px" },
  );
  const item = (f: string) => {
    const sample = h("span", { class: `fp-sample${o.sample ? " text" : ""}`, "aria-hidden": "true", "data-sample": f }, o.sample ?? "Abc");
    seen.observe(sample);
    return h(
      "button",
      {
        type: "button",
        class: `fp-item${f === current ? " on" : ""}`,
        role: "option",
        "aria-selected": f === current ? "true" : "false",
        "data-font": f,
        title: f,
        onmouseenter: () => o.preview?.(f),
        onclick: () => {
          rememberFont(f);
          pick(f);
        },
      },
      o.sample ? h("span", { class: "fp-check" }, f === current ? inlineIcon("check", 12) : null) : null,
      h("span", { class: "fp-name" }, f),
      sample,
    );
  };
  const draw = () => {
    const q = search.value.trim().toLowerCase();
    const match = (f: string) => !q || f.toLowerCase().includes(q);
    const recent = recentFonts().filter(match);
    const system = all.filter((f) => !BUNDLED.includes(f) && match(f));
    const own = BUNDLED.filter(match);
    const typed = q && !all.some((f) => f.toLowerCase() === q) ? [search.value.trim()] : [];
    const section = (title: string, fonts: string[]) => (fonts.length ? [h("div", { class: "fp-h" }, title), ...fonts.map(item)] : []);
    seen.disconnect();
    list.replaceChildren(...section(labels.recent, recent), ...section(labels.system, [...typed, ...system]), ...section(labels.bundled, own));
  };
  search.addEventListener("input", draw);
  if (o.preview) list.addEventListener("mouseleave", () => o.preview?.(null));
  search.addEventListener("keydown", (e) => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    (list.querySelector<HTMLButtonElement>(".fp-item"))?.click();
  });
  const load = () => void systemFonts().then((fonts) => ((all = fonts), draw()));
  load();
  // The click that opened the menu lets the browser hand over this computer's fonts.
  search.addEventListener("pointerdown", load);
  draw();
  setTimeout(() => search.focus());
  return h("div", { class: "fp" }, search, list);
}
