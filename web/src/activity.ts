/**
 * Tells the server the user is working (playback, clicks, keys, drags), at
 * most once a second: animations are rendered to video only while the
 * editor is idle (or after a longest wait); the animation whose sequence is
 * open is left for later (src/core/render-policy.ts).
 */
let last = 0;
const EVERY_MS = 1000;
/** Animation whose sequence is open: the server does not render it meanwhile. */
let editing: string | null = null;

function post(): void {
  void fetch("/api/activity", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ editing }) }).catch(() => {});
}

export function reportActivity(): void {
  const now = performance.now();
  if (now - last < EVERY_MS) return;
  last = now;
  post();
}

/** The sequence of this animation was opened (or closed: null). Told at once. */
export function setEditingAnimation(assetId: string | null): void {
  if (editing === assetId) return;
  editing = assetId;
  last = performance.now();
  post();
}

/** Clicks, keys and the wheel anywhere in the page count as activity. */
export function watchUserActivity(target: Document = document): void {
  for (const ev of ["pointerdown", "keydown", "wheel"]) target.addEventListener(ev, reportActivity, { capture: true, passive: true });
  // Dragging (scrubbing, moving clips) is activity too.
  target.addEventListener("pointermove", (e) => (e as PointerEvent).buttons && reportActivity(), { capture: true, passive: true });
}
