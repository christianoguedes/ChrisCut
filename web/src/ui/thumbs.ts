/**
 * The small pictures of the library's items and the timeline's clips
 * (`GET /api/footage/thumb/:assetId?t=`), loaded so they never get in the way:
 *
 * - only what is on screen (or about to be): a picture waits until its place is seen;
 * - a few at a time: a browser opens at most six connections to the app, and a timeline
 *   full of clips asking for all its pictures at once made every other request of the
 *   page (transcripts, waveforms, a save) wait behind them;
 * - a picture loaded once is shown at once from then on (the browser keeps it), so a
 *   redraw of the timeline, which makes its elements again, asks for nothing and does
 *   not blink.
 */

/** Pictures asked of the server at the same time. */
const AT_ONCE = 2;
/** A picture that could not be made (a file not ready yet) is tried again after this long. */
const RETRY_MS = 30_000;

/** Addresses loaded once in this page. */
const loaded = new Set<string>();
/** Addresses that failed, and when. */
const failed = new Map<string, number>();
const waiting: { img: HTMLImageElement; url: string }[] = [];
const urlOf = new WeakMap<Element, string>();
let running = 0;

const seen: IntersectionObserver | null =
  typeof IntersectionObserver === "undefined"
    ? null
    : new IntersectionObserver(
        (entries) => {
          for (const e of entries) {
            if (!e.isIntersecting) continue;
            seen!.unobserve(e.target);
            const url = urlOf.get(e.target);
            if (url) waiting.push({ img: e.target as HTMLImageElement, url });
          }
          pump();
        },
        { rootMargin: "300px" },
      );

function pump(): void {
  while (running < AT_ONCE && waiting.length) {
    const { img, url } = waiting.shift()!;
    // A redraw made the element again: the new one asks for itself.
    if (!img.isConnected) continue;
    if (loaded.has(url)) {
      img.src = url;
      continue;
    }
    running++;
    const end = (ok: boolean) => {
      running--;
      if (ok) loaded.add(url);
      else failed.set(url, Date.now());
      pump();
    };
    img.addEventListener("load", () => end(true), { once: true });
    img.addEventListener("error", () => end(false), { once: true });
    img.src = url;
  }
}

/**
 * Gives `img` the picture at `url` when its turn comes. False when that picture failed a
 * moment ago (the caller shows what it shows without one); the element's own `error`
 * event tells a failure that happens later.
 */
export function loadThumb(img: HTMLImageElement, url: string): boolean {
  if (loaded.has(url)) {
    img.src = url;
    return true;
  }
  const at = failed.get(url);
  if (at !== undefined) {
    if (Date.now() - at < RETRY_MS) return false;
    failed.delete(url);
  }
  if (seen) {
    urlOf.set(img, url);
    seen.observe(img);
  } else {
    waiting.push({ img, url });
    queueMicrotask(pump);
  }
  return true;
}
