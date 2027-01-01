/**
 * A media element's volume, also above 100 %.
 *
 * An element's own `volume` stops at 1, so a clip at 200 % or with "Level
 * volume" raising it would sound in the preview as at 100 %, and not like the
 * render. The first time an element is asked for more than 1 it is routed
 * through a gain node of one shared AudioContext, and stays routed: from then
 * on `volume` carries the part up to 1 and the node the part above it. An
 * element never asked for more than 1 is left exactly as before.
 *
 * Nothing here is heavy: one WeakMap lookup and, at most, two assignments.
 */

/** Most the node multiplies by (a clip at 400 % with +24 dB of level would ask for 63). */
export const MAX_ELEMENT_GAIN = 16;

type Ctx = AudioContext;
let ctx: Ctx | null | undefined;
const routed = new WeakMap<HTMLMediaElement, GainNode>();

function context(): Ctx | null {
  if (ctx !== undefined) return ctx;
  const make = (globalThis as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext }).AudioContext ?? (globalThis as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  try {
    ctx = make ? new make() : null;
  } catch {
    ctx = null;
  }
  return ctx;
}

function route(el: HTMLMediaElement): GainNode | undefined {
  const c = context();
  if (!c) return undefined;
  try {
    const node = c.createGain();
    c.createMediaElementSource(el).connect(node).connect(c.destination);
    routed.set(el, node);
    return node;
  } catch {
    // An element that cannot be routed keeps its own volume (up to 100 %).
    return undefined;
  }
}

/** Sets how loud the element plays: 0 silent, 1 as recorded, above 1 louder (up to `MAX_ELEMENT_GAIN`). */
export function setElementGain(el: HTMLMediaElement, gain: number): void {
  const g = Number.isFinite(gain) ? Math.max(0, Math.min(MAX_ELEMENT_GAIN, gain)) : 0;
  const node = routed.get(el) ?? (g > 1.001 ? route(el) : undefined);
  el.volume = Math.min(1, g);
  if (!node) return;
  const want = Math.max(1, g);
  if (Math.abs(node.gain.value - want) > 1e-4) node.gain.value = want;
  // A context made before the person touched the page waits: without this a routed element would be silent.
  if (ctx && ctx.state === "suspended" && !el.paused) void ctx.resume().catch(() => undefined);
}

/** How loud the element is set to play (what `setElementGain` was given, after its limits). */
export function elementGain(el: HTMLMediaElement): number {
  const node = routed.get(el);
  return node && node.gain.value > 1 ? node.gain.value : el.volume;
}
