/**
 * When animations are rendered to WebM, and which source the preview uses.
 *
 * - A render starts after a quiet moment (no playback, edits or clicks for a
 *   few seconds), or after at most MAX_WAIT even if the person keeps working,
 *   one at a time, in timeline order. Once started it is NOT stopped by
 *   activity (it runs at a lower priority instead): stopping at every click
 *   meant that, on a busy session, it started over and never finished.
 * - It is stopped only when its version is stale, during an export, or when
 *   the person opens that animation's sequence to edit it (it changes all the
 *   time there; the others keep rendering).
 * - "wait" mode (slow computers): renders start at once and the preview waits
 *   for the video instead of playing the animation live.
 * - The WebM of the CURRENT fingerprint has preference in the preview;
 *   without it the preview shows the animation live (HTML-in-Canvas).
 * - Any change in the animation's folder changes the fingerprint: the old
 *   video stops being used at once and a new render is queued.
 * - The export renders whatever is missing before it starts (render.ts).
 *
 * Pure functions (no Node, no DOM): the server and the browser use them and
 * the tests check them directly.
 */

/** Default quiet time before rendering (ms). */
export const IDLE_RENDER_MS = 3000;
/** Longest wait for a quiet moment before rendering anyway (ms). */
export const MAX_WAIT_RENDER_MS = 15000;

/** An "editing" mark older than this (ms) without news is dropped (a page that closed without saying so). */
export const EDITING_TTL_MS = 10 * 60_000;

/** How the preview gets animations: live while their video is prepared, or waiting for the video. */
export type AnimationPreviewMode = "live" | "wait";

export interface IdleRenderItem {
  /** Unique key of one render (asset path + fingerprint). */
  key: string;
  /** The WebM of this key exists. */
  ready: boolean;
  /** This key already failed (not retried until it changes). */
  failed?: boolean;
  /** Its sequence is open for editing: not rendered meanwhile. */
  editing?: boolean;
  /** When this key was first seen missing (ms, same clock as now). */
  since?: number;
}

export interface IdleRenderState {
  now: number;
  /** Last user activity (ms, same clock as now). */
  lastActivity: number;
  idleMs: number;
  /** Default MAX_WAIT_RENDER_MS. */
  maxWaitMs?: number;
  mode?: AnimationPreviewMode;
  /** Key being rendered in the background, if any. */
  running: string | null;
  /** Another heavy job (export, render) is running: do not compete with it. */
  busy: boolean;
  items: IdleRenderItem[];
}

export type IdleRenderAction =
  | { kind: "start"; key: string }
  | { kind: "cancel"; key: string; reason: "stale" | "busy" | "editing" }
  | { kind: "wait"; ms: number }
  | { kind: "none" };

/** Renders still missing, in order (the one being edited left out). */
export function missingRenders(items: IdleRenderItem[]): IdleRenderItem[] {
  return items.filter((i) => !i.ready && !i.failed && !i.editing);
}

/** What the background renderer should do now. */
export function idleRenderDecision(s: IdleRenderState): IdleRenderAction {
  const quiet = s.now - s.lastActivity;
  const missing = missingRenders(s.items);
  if (s.running) {
    if (s.items.some((i) => i.key === s.running && i.editing)) return { kind: "cancel", key: s.running, reason: "editing" };
    if (!missing.some((i) => i.key === s.running)) return { kind: "cancel", key: s.running, reason: "stale" };
    if (s.busy) return { kind: "cancel", key: s.running, reason: "busy" };
    return { kind: "none" };
  }
  if (!missing.length || s.busy) return { kind: "none" };
  const next = missing[0];
  if (s.mode === "wait" || quiet >= s.idleMs) return { kind: "start", key: next.key };
  const waited = s.now - (next.since ?? s.now);
  const maxWait = s.maxWaitMs ?? MAX_WAIT_RENDER_MS;
  if (waited >= maxWait) return { kind: "start", key: next.key };
  return { kind: "wait", ms: Math.min(s.idleMs - quiet, maxWait - waited) };
}

export type PreviewSource = "video" | "live" | "none";

/**
 * Which source the preview draws for an animation clip: the WebM of the
 * current fingerprint when it exists (lightest to play), else live when the
 * browser can draw HTML into the canvas, else nothing until the render ends
 * (browsers without HTML-in-Canvas, as before the live engine).
 */
export function previewSource(o: { videoReady: boolean; liveSupported: boolean; liveFailed?: boolean; preferLive?: boolean }): PreviewSource {
  const live = o.liveSupported && !o.liveFailed;
  if (o.preferLive && live) return "live";
  if (o.videoReady) return "video";
  return live ? "live" : "none";
}
