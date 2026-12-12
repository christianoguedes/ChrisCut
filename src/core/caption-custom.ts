/**
 * Custom caption animations ("✦ <name> · AI"): a small plain-JS file the
 * assistant writes in the project's `<animations>/<captions>/` folder. The
 * caption runtime (`CAPTION_RUNTIME` in captions.ts) keeps doing everything
 * else (phrases, line modes and their exact fitting, the raise over a tarja,
 * neighbours pushed aside by a word that grows, fades); the file only says
 * how each word looks at each instant.
 *
 * Contract of the file (a script body, not a module):
 *
 *   function draw(w, u) { ... return { opacity, x, y, scale, rotate, color,
 *     textShadow, backgroundColor, fontWeight, letters }; }
 *   function css(o) { return "...extra CSS..."; }   // optional
 *
 * `draw` is called for every word of the phrase on screen, every frame, with
 * - w.t: the time (s); w.start / w.end: when the word is said; w.next: when
 *   the next word starts (the phrase's end for the last one); w.current: the
 *   word is being said (t in [start, max(end, next)));
 * - w.index / w.count: the word's place in its phrase; w.text, w.letters
 *   (letters in the word); w.phrase: { index, start, end, count };
 * - w.k: pixel scale of the page (1 at full size; multiply px inside strings
 *   such as textShadow by it); w.color: the text color of the style;
 *   w.colors: the declared colors, id → "#RRGGBB" (the person picks them);
 * and `u`, helpers: clamp(x), mix(hexA, hexB, m) (a CSS color), rgba(hex,
 * a), lerp(a, b, m), back(x) (ease out with overshoot), out(x) (ease out).
 * Every returned field is optional (missing = the plain word): opacity 0–1;
 * x, y: offset in frame px; scale (the runtime pushes the neighbours of a
 * word that grows); rotate in degrees; color, textShadow, backgroundColor:
 * CSS strings (no url()); fontWeight: 100–900; letters: share of the
 * letters shown, 0–1 (only with `letters: true` in the style's `custom`).
 * `css(o)` gets { k, colors, color, fontSize } and returns CSS added to the
 * captions page (selectors .grp phrase, .line, .w word, .c letter).
 *
 * The code runs only in a browser page: the export's captions composition
 * (headless Chrome) and the same composition in the editor's preview iframe.
 * It is never run in Node: it is only checked here (pure checks) and parsed
 * by esbuild on the server. Any error at run time (a throw, a syntax error)
 * draws the captions as static text instead; the export never breaks.
 *
 * Browser-safe: no Node imports.
 */
import { t } from "../i18n/index.js";

/** Largest custom caption animation file (it is a small function, not a library). */
export const MAX_CUSTOM_CAPTION_BYTES = 64 * 1024;
/** Most colors one animation may declare. */
export const MAX_CUSTOM_COLORS = 6;
export const CUSTOM_COLOR_ID = /^[A-Za-z][A-Za-z0-9_-]{0,23}$/;

/** What `subtitles.style.custom` holds. */
export interface CustomCaption {
  name: string;
  /** The file, relative to the project folder ("/"-separated). */
  path: string;
  colors?: Record<string, { label: string; value: string }>;
  letters?: boolean;
}

/** A custom animation carried by "my default" (settings): the code itself, written into a project when applied. */
export interface CustomCaptionPreset {
  name: string;
  code: string;
  colors?: Record<string, { label: string; value: string }>;
  letters?: boolean;
}

/**
 * Names the code may not use: no access to the page or the network, no
 * modules, no way to build code from text, nothing that changes from one run
 * to the next (the preview and the export must draw the same frame).
 * `ANYWHERE` are refused in strings too (bracket access); `IN_CODE` only
 * outside strings and comments (they are common words: "top" in CSS text).
 */
const ANYWHERE = [
  "window", "document", "globalThis", "opener", "navigator",
  "fetch", "XMLHttpRequest", "WebSocket", "EventSource", "Worker", "SharedWorker", "importScripts", "postMessage",
  "require", "import", "process",
  "eval", "Function", "constructor", "__proto__", "prototype", "Reflect", "Proxy", "defineProperty", "getPrototypeOf",
  "setTimeout", "setInterval", "requestAnimationFrame", "queueMicrotask", "Promise",
  "localStorage", "sessionStorage", "indexedDB", "cookie",
];
const IN_CODE = ["self", "parent", "top", "frames", "location", "export", "module", "async", "await", "Date", "performance", "random", "crypto", "with", "this", "arguments"];
const wordRe = (list: string[]) => new RegExp(`(?<![\\w$])(${list.join("|")})(?![\\w$])`);
const ANYWHERE_RE = wordRe(ANYWHERE);
const IN_CODE_RE = wordRe(IN_CODE);

/** The code without its comments (`strings`: false also blanks string and template literal contents). */
function stripJs(code: string, strings: boolean): string {
  let out = "";
  let i = 0;
  while (i < code.length) {
    const c = code[i];
    const n = code[i + 1];
    if (c === "/" && n === "/") {
      while (i < code.length && code[i] !== "\n") i++;
      out += " ";
    } else if (c === "/" && n === "*") {
      const e = code.indexOf("*/", i + 2);
      i = e < 0 ? code.length : e + 2;
      out += " ";
    } else if (c === '"' || c === "'" || c === "`") {
      let j = i + 1;
      while (j < code.length && code[j] !== c) j += code[j] === "\\" ? 2 : 1;
      out += strings ? code.slice(i, j + 1) : `${c}${c}`;
      i = j + 1;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

/**
 * Pure checks of a custom caption animation's code: null when it may be
 * used, else the reason (in the app's language). A guard, not a sandbox: the
 * code runs in the captions page like any animation in the project.
 */
export function checkCustomCaptionCode(code: string): string | null {
  if (typeof code !== "string" || !code.trim()) return t("captionCustom.empty");
  if (code.includes("\u0000")) return t("captionCustom.binary");
  if (new TextEncoder().encode(code).length > MAX_CUSTOM_CAPTION_BYTES) return t("captionCustom.tooBig", { kb: MAX_CUSTOM_CAPTION_BYTES / 1024 });
  if (/<\/?script|<!--/i.test(code)) return t("captionCustom.forbidden", { word: "<script" });
  // Escapes could spell a forbidden name (f\u0065tch).
  if (/\\u|\\x/i.test(code)) return t("captionCustom.forbidden", { word: "\\u / \\x" });
  const noComments = stripJs(code, true);
  if (/url\s*\(|@import|\b(https?|wss?|file):\/\/|data:[a-z]+\//i.test(noComments)) return t("captionCustom.network");
  const m = ANYWHERE_RE.exec(noComments) ?? IN_CODE_RE.exec(stripJs(code, false));
  if (m) return t("captionCustom.forbidden", { word: m[1] });
  if (!/(?<![\w$])function\s+draw\s*\(/.test(noComments)) return t("captionCustom.noDraw");
  return null;
}

/** Checks declared colors: null when fine, else the reason. */
export function checkCustomCaptionColors(colors: unknown): string | null {
  if (colors === undefined) return null;
  if (!colors || typeof colors !== "object" || Array.isArray(colors)) return t("captionCustom.badColors");
  const entries = Object.entries(colors as Record<string, unknown>);
  if (entries.length > MAX_CUSTOM_COLORS) return t("captionCustom.tooManyColors", { n: MAX_CUSTOM_COLORS });
  for (const [id, v] of entries) {
    const c = v as { label?: unknown; value?: unknown };
    if (!CUSTOM_COLOR_ID.test(id) || !c || typeof c.label !== "string" || !c.label.trim() || c.label.length > 40 || typeof c.value !== "string" || !/^#[0-9A-Fa-f]{6}$/.test(c.value))
      return t("captionCustom.badColor", { id });
  }
  return null;
}

/** A custom caption file path a project may hold: relative, inside the project, a .js file. */
export function isSafeCustomCaptionPath(p: string): boolean {
  if (typeof p !== "string" || !p || p.length > 260) return false;
  if (/^([a-z]+:|[\\/])/i.test(p) || p.includes("\u0000")) return false;
  const parts = p.split(/[\\/]/);
  return !parts.some((s) => s === ".." || s === "." || s === "") && /\.js$/i.test(p);
}

/** The declared colors as id → "#RRGGBB" (what `draw` receives in w.colors). */
export function customCaptionColorValues(c: CustomCaption | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [id, v] of Object.entries(c?.colors ?? {})) out[id] = v.value;
  return out;
}

/**
 * The script that defines the hook in the captions page
 * (`window.__chrisCaptionHook`). A separate <script> element: a syntax error
 * in the code only loses this one (the hook stays null: static captions).
 */
export function customCaptionScripts(code: string): string {
  return `<script>window.__chrisCaptionHook=null;</script>
<script>
window.__chrisCaptionHook=(function(){"use strict";
${code}
;return{draw:typeof draw==="function"?draw:null,css:typeof css==="function"?css:null};})();
</script>`;
}
