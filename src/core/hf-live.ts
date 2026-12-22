/**
 * HyperFrames compositions served live to the editor (same origin as the
 * UI, at /hf/<assetId>/...), so the preview can draw them into its canvas
 * with HTML-in-Canvas instead of waiting for a render.
 *
 * - `resolveInside` keeps every request inside the animation's folder.
 * - `injectLive` adds to the composition's HTML what the editor needs: the
 *   page is muted (the composition's sound is the mixer's job), the per-clip
 *   variable values (`window.__hfVariables`, read by the HyperFrames runtime;
 *   `window.__chrisSetVariables` changes them later without a reload), a
 *   style that keeps each `<canvas>` in its place when the page is captured
 *   (`CANVAS_PLACE`) and
 *   the HyperFrames runtime itself, the same one the render injects,

 *   which registers the timelines and exposes `window.__player` (seek) and
 *   `window.__renderReady`.
 */
import { createRequire } from "node:module";
import path from "node:path";

const require = createRequire(import.meta.url);

/** Folders never served (caches, renders, VCS), same list as the fingerprint skips. */
const BLOCKED = new Set(["node_modules", ".git", ".chris-cache", ".hyperframes"]);

/**
 * Absolute path of `rel` (URL path segments, already decoded) inside `root`,
 * or null when it would leave the folder or touch a blocked folder.
 */
export function resolveInside(root: string, segments: string[]): string | null {
  if (!segments.length) return null;
  for (const s of segments) {
    if (!s || s === "." || s === ".." || s.includes("\0") || /[\\/]/.test(s) || /^[a-zA-Z]:/.test(s)) return null;
  }
  if (segments.some((s) => BLOCKED.has(s.toLowerCase()))) return null;
  const base = path.resolve(root);
  const abs = path.resolve(base, ...segments);
  const rel = path.relative(base, abs);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return null;
  return abs;
}

export interface LiveInjectOptions {
  /** URL of the HyperFrames runtime (IIFE). */
  runtimeUrl: string;
  /** A clip's values of the composition's variables (`clip.variables`), read by the runtime at start. */
  variables?: Record<string, unknown>;
  /** URL of the stylesheet with the fonts the render embeds (core/hf-fonts.ts). */
  fontsUrl?: string;
}

const MUTE = `<script data-chris-live>(function(){var P=HTMLMediaElement.prototype,p=P.play;P.play=function(){this.muted=true;return p.apply(this,arguments)};
document.addEventListener("DOMContentLoaded",function(){document.querySelectorAll("audio,video").forEach(function(m){m.muted=true})});})();</script>`;

/**
 * `window.__chrisSetVariables(values)`: the preview changes a clip's values
 * without reloading the page. Sets the values the runtime reads
 * (`__hfVariables`), then re-applies the bindings of the top-level
 * composition as the runtime does at start: `data-var-text` (first text
 * node), `data-var-src` and the CSS custom properties `--id` on the root.
 * Returns false when a script of the composition reads the values itself
 * (getVariables): only a reload shows them then.
 */
const SET_VARIABLES = `<script data-chris-live>(function(){
function own(){var s=document.querySelectorAll("script:not([data-chris-live])");for(var i=0;i<s.length;i++){if(!s[i].src&&/getVariables|__hfVariables/.test(s[i].textContent||""))return true}return false}
function setText(e,t){if(!e.children.length){e.textContent=t;return}var done=false;for(var n=e.firstChild;n;n=n.nextSibling)if(n.nodeType===3){n.nodeValue=done?"":t;done=true}if(!done)e.insertBefore(document.createTextNode(t),e.firstChild)}
window.__chrisSetVariables=function(v){if(own())return false;window.__hfVariables=v||{};
var all=window.__hyperframes&&window.__hyperframes.getVariables?window.__hyperframes.getVariables():(v||{});
var roots=document.querySelectorAll("[data-composition-id]"),root=null;for(var i=0;i<roots.length;i++){if(roots[i].hasAttribute("data-width")){root=roots[i];break}}root=root||roots[0];
var mine=function(e){var c=e.closest("[data-composition-id]");return !root||!c||c===root};
document.querySelectorAll("[data-var-text]").forEach(function(e){var k=e.getAttribute("data-var-text").trim();if(mine(e)&&all[k]!=null)setText(e,String(all[k]))});
document.querySelectorAll("[data-var-src]").forEach(function(e){var k=e.getAttribute("data-var-src").trim();if(mine(e)&&typeof all[k]==="string"&&all[k])e.setAttribute("src",all[k])});
[document.documentElement,root].forEach(function(el){if(!el)return;for(var k in all){var x=all[k];if(typeof x==="string"&&x!==""||typeof x==="number")el.style.setProperty("--"+k,String(x))}});
return true}})();</script>`;

/**
 * A `<canvas>` of a page drawn with HTML-in-Canvas is put at the corner of its
 * transform space, whatever its place in the layout (Chromium, still so in
 * 158): one moved by left/top, a margin or its parent's box showed cut, in the
 * wrong place. `backface-visibility: hidden` gives the canvas a transform space
 * of its own at its place, without the stacking context a transform would make
 * (so nothing changes order). `:where` keeps the rule under any of the page's own.
 */
const CANVAS_PLACE = `<style data-chris-live>:where(canvas){backface-visibility:hidden}</style>`;

const json = (v: unknown) => JSON.stringify(v).replace(/</g, "\\u003c");

/** The composition HTML as the live preview loads it. */
export function injectLive(html: string, o: LiveInjectOptions): string {
  let head = CANVAS_PLACE + MUTE + SET_VARIABLES;
  if (o.variables && Object.keys(o.variables).length) head += `<script data-chris-live>window.__hfVariables=${json(o.variables)};</script>`;
  const attr = (v: string) => v.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
  if (o.fontsUrl) head += `<link data-chris-live rel="stylesheet" href="${attr(o.fontsUrl)}">`;
  const runtime = `<script data-chris-live src="${o.runtimeUrl.replace(/"/g, "&quot;")}"></script>`;
  // Already carries a runtime (e.g. a compiled composition): do not add a second one.
  const hasRuntime = /hyperframe[s]?[.-]runtime/i.test(html);
  let out = html;
  const headOpen = out.match(/<head[^>]*>/i);
  if (headOpen) out = out.replace(headOpen[0], headOpen[0] + head);
  else {
    const htmlOpen = out.match(/<html[^>]*>/i);
    out = htmlOpen ? out.replace(htmlOpen[0], htmlOpen[0] + head) : head + out;
  }
  if (!hasRuntime) {
    const i = out.toLowerCase().lastIndexOf("</body>");
    out = i >= 0 ? out.slice(0, i) + runtime + out.slice(i) : out + runtime;
  }
  return out;
}

/** The HyperFrames runtime that comes with the bundled CLI (same version as the renders). */
export function runtimeFile(): string {
  return path.join(path.dirname(require.resolve("hyperframes/package.json")), "dist", "hyperframe.runtime.iife.js");
}
