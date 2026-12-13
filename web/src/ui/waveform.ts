/**
 * Audio waveforms drawn inside the timeline clips (data from GET /api/waveform/:id).
 *
 * The peaks of a file are fetched once (two requests at a time: the server
 * computes two at a time and keeps the others waiting, and waiting requests
 * must not take the connections a save or the preview's media need) and kept
 * with a max pyramid, so the wave of any clip, at any zoom, is cut from them
 * at the cost of the columns it shows, however long the file is.
 */

export interface Wave {
  rate: number;
  peaks: Uint8Array;
  /** Max pyramid over `peaks` (level k: the loudest of each 2^k peaks), made when first needed. */
  levels?: Uint8Array[];
}

interface Pending {
  url: string;
  onReady: () => void;
  /** Pruned while waiting or in flight: its answer is thrown away. */
  dropped: boolean;
}

/** `undefined` while it is not in the map, a `Pending` while it loads, then the wave (null: no sound, or it failed). */
const cache = new Map<string, Wave | null | Pending>();
/** Keys whose peaks come from another URL than the asset's (sounds inside a sequence), oldest first. */
const custom: string[] = [];
/** Far more than one sequence shows at once: dropping one still on screen would fetch it again on every draw. */
const MAX_CUSTOM = 256;
const MAX_CANVAS = 4000;
/** Requests at once; the rest wait their turn in `queue`. */
export const WAVEFORM_FETCHES = 2;
const queue: string[] = [];
let flying = 0;

const isPending = (v: Wave | null | Pending | undefined): v is Pending => !!v && "onReady" in v;

const defaultUrl = (assetId: string) => `/api/waveform/${encodeURIComponent(assetId)}`;

/** The cache key of an asset's own waveform (what `pruneWaveforms` is given). */
export function waveKey(assetId: string, version: string): string {
  const url = defaultUrl(assetId);
  return `${assetId}|${version}|${url}`;
}

function pump(): void {
  while (flying < WAVEFORM_FETCHES && queue.length) {
    const key = queue.shift()!;
    const p = cache.get(key);
    if (!isPending(p)) continue;
    flying++;
    fetch(p.url)
      .then((r) => (r.ok ? r.json() : null))
      .then((w: { rate: number; peaks: string } | null) => {
        if (p.dropped) return;
        cache.set(key, w ? { rate: w.rate, peaks: Uint8Array.from(atob(w.peaks), (ch) => ch.charCodeAt(0)) } : null);
        p.onReady();
      })
      .catch(() => {
        if (!p.dropped) cache.set(key, null);
      })
      .finally(() => {
        flying--;
        pump();
      });
  }
}

function load(key: string, url: string, onReady: () => void, isCustom: boolean): Wave | null | undefined {
  const c = cache.get(key);
  if (isPending(c)) return undefined;
  if (c !== undefined) return c;
  cache.set(key, { url, onReady, dropped: false });
  if (isCustom) {
    custom.push(key);
    while (custom.length > MAX_CUSTOM) drop(custom.shift()!);
  }
  queue.push(key);
  pump();
  return undefined;
}

function drop(key: string): void {
  const c = cache.get(key);
  if (isPending(c)) c.dropped = true;
  cache.delete(key);
}

/**
 * The peaks of `assetId` (null: none; undefined until they arrive, then
 * `onReady`). The same object every time, so a caller can tell "nothing new"
 * by comparing it.
 */
export function waveData(assetId: string, version: string, onReady: () => void): Wave | null | undefined {
  const url = defaultUrl(assetId);
  return load(`${assetId}|${version}|${url}`, url, onReady, false);
}

/**
 * Forgets the waveforms of assets that left the project (or whose file
 * changed): `inUse` has the `waveKey` of every one still wanted.
 */
export function pruneWaveforms(inUse: ReadonlySet<string>): void {
  for (const key of [...cache.keys()]) {
    if (inUse.has(key) || custom.includes(key)) continue;
    drop(key);
  }
}

/** How many waveforms are kept or loading (tests). */
export function waveformCacheSize(): number {
  return cache.size;
}

function levelsOf(w: Wave): Uint8Array[] {
  if (w.levels) return w.levels;
  const levels = [w.peaks];
  for (let cur = w.peaks; cur.length > 1; ) {
    const next = new Uint8Array(Math.ceil(cur.length / 2));
    for (let i = 0; i < next.length; i++) next[i] = Math.max(cur[2 * i]!, cur[2 * i + 1] ?? 0);
    levels.push(next);
    cur = next;
  }
  return (w.levels = levels);
}

/** The loudest peak in [a, b): exact, in O(log(b - a)) through the pyramid. */
function peakIn(w: Wave, a: number, b: number): number {
  b = Math.min(b, w.peaks.length);
  let peak = 0;
  if (b - a <= 8) {
    for (let i = a; i < b; i++) if (w.peaks[i]! > peak) peak = w.peaks[i]!;
    return peak;
  }
  const levels = levelsOf(w);
  for (let k = 0; a < b; k++) {
    const lv = levels[k]!;
    if (a & 1) peak = Math.max(peak, lv[a++]!);
    if (b & 1) peak = Math.max(peak, lv[--b]!);
    a >>= 1;
    b >>= 1;
  }
  return peak;
}

/**
 * The wave from `from` to `from + len` seconds of the file as an SVG path in
 * a `columns` × `height` box, one bar per column. Only the columns from `x0`
 * to `x1` are made (a clip wider than what the timeline shows).
 */
export function wavePath(w: Wave, from: number, len: number, columns: number, height: number, volume: number, x0 = 0, x1 = columns): string {
  const mid = height / 2;
  const gain = Math.min(1.5, Math.max(0.15, Math.sqrt(volume)));
  let d = "";
  for (let x = Math.max(0, Math.floor(x0)); x < x1 && x < columns; x++) {
    const a = Math.floor((from + (x / columns) * len) * w.rate);
    const b = Math.max(a + 1, Math.floor((from + ((x + 1) / columns) * len) * w.rate));
    const hh = Math.min(1, (peakIn(w, a, b) / 255) * gain) * mid;
    if (hh > 0.3) d += `M${x} ${+(mid - hh).toFixed(1)}h1v${+(hh * 2).toFixed(1)}h-1z`;
  }
  return d;
}

/**
 * The element that shows a wave `width` px wide (stretched to its clip by
 * CSS); null when there is no room for one. `visible` (px from the left
 * edge) limits the drawing to that part.
 *
 * An SVG, not a canvas: Chrome gives every canvas a compositing layer of its
 * own (and the gain line above it another), and a long video's hundreds of
 * clips made every frame of the editor slow. The SVG is painted with the rest.
 */
export function waveSvg(w: Wave, from: number, len: number, width: number, height: number, volume: number, visible?: [number, number]): SVGSVGElement | null {
  if (width < 2 || height < 2) return null;
  const cw = Math.min(MAX_CANVAS, Math.round(width));
  const ch = Math.round(height);
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("class", "tl-wave");
  svg.setAttribute("viewBox", `0 0 ${cw} ${ch}`);
  svg.setAttribute("preserveAspectRatio", "none");
  svg.setAttribute("height", String(ch));
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(SVG_NS, "path");
  const k = cw / width;
  path.setAttribute("d", visible ? wavePath(w, from, len, cw, ch, volume, visible[0] * k, Math.ceil(visible[1] * k)) : wavePath(w, from, len, cw, ch, volume));
  path.setAttribute("fill", "rgba(255,255,255,0.45)");
  svg.appendChild(path);
  return svg;
}

/**
 * The waveform of `assetId` from `from` to `from + len` seconds of the file,
 * `width` px wide; null until the data arrives (then `onReady`).
 */
export function waveformElement(
  assetId: string,
  version: string,
  from: number,
  len: number,
  width: number,
  height: number,
  volume: number,
  onReady: () => void,
  /** Where the peaks come from (default: the asset's waveform). */
  url = defaultUrl(assetId),
): SVGSVGElement | null {
  const w = load(`${assetId}|${version}|${url}`, url, onReady, url !== defaultUrl(assetId));
  return w ? waveSvg(w, from, len, width, height, volume) : null;
}

const SVG_NS = "http://www.w3.org/2000/svg";
