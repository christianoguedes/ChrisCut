/**
 * How a media element follows the preview's clock, the same for the pictures (VideoPool) and
 * the sounds (SoundPool).
 *
 * - At rest the element is paused on the exact time.
 * - While playing, a small drift is corrected through `playbackRate` and a big one by one seek
 *   that lands where the clock will be when the element runs again (`Leads`).
 * - After a start or a seek the element is left alone until its position really advances. An
 *   element with sound says its seek is done long before it runs again: it waits for the sound
 *   output to start over (about 0.3 s on a Bluetooth headset, 0.8 s after `play()`). Judging
 *   it meanwhile finds it late and seeks again, and again, for ever: a few pictures per second
 *   and crackling sound.
 * - At Play the clock waits for the elements with sound to run (`StartGate`), so nothing
 *   starts late and has to jump.
 */

/** Drift (clock seconds) corrected by a seek instead of through the rate. */
export const HARD_DRIFT = 0.15;
/**
 * The fastest an element is asked to play (media seconds per second of wall time: the clip's
 * speed times the preview's rate). Chromium throws on a playbackRate over 16, and over about 12
 * the sound no longer keeps up (measured, Chromium 159).
 */
export const MAX_ELEMENT_RATE = 12;
export const canFollow = (rate: number): boolean => rate <= MAX_ELEMENT_RATE;
/** A hair past the frame start so the decoder lands on the intended frame. */
export const NUDGE = 0.0005;
/** Longest lead of a catch-up seek (clock seconds): a slower element is left to land late. */
const MAX_LEAD = 1;
/** The clock moved this far between two frames: the person jumped on the timeline. */
const JUMP = 0.5;
/**
 * The position must advance this far (seconds) after a start or a seek for the element to count
 * as running: when a seek lands the position moves a little (about 0.02 s) and stops again.
 */
const RUNNING = 0.05;
/** An element that still does not run this long after its seek landed is judged as it is. */
const RESUME_TIMEOUT_MS = 1500;
/** Longest the clock waits at Play for the elements with sound. */
const START_TIMEOUT_MS = 1500;
/**
 * An element with sound keeps its exact rate while its drift (clock seconds) is under NUDGE_ON,
 * and once nudged goes back to it under NUDGE_OFF: every change of rate re-times the sound, so
 * following a drift nobody can see or hear only costs sound quality.
 */
const NUDGE_ON = 0.03;
const NUDGE_OFF = 0.01;
/** The rate moves in steps of 0.5%, so it is written only when it really changes. */
const RATE_STEPS = 200;

/**
 * Seconds the clock moves while an element seeks and runs again on this computer, learned from
 * how late each catch-up seek landed and shared by the elements of the same kind: the next seek
 * of any of them aims that far ahead. Elements with sound wait for the sound output, the silent
 * ones do not, so each kind has its own.
 */
export class Leads {
  audible = 0;
  muted = 0;
}

/** An element that follows the clock. */
export interface Follower<E extends HTMLMediaElement = HTMLMediaElement> {
  el: E;
  /** Where the seek on its way was asked to land (null: none). */
  seekingTo: number | null;
  /** Added to every seek (NUDGE for pictures, 0 for sounds). */
  nudge: number;
  /** Started or seeked while playing and not seen running yet: its drift is not judged. */
  waiting: boolean;
  /** Position when the start or seek landed (null: not landed yet), and when that was. */
  mark: number | null;
  markAt: number;
  /** A catch-up seek is on its way: how far off it runs again corrects the lead. */
  learns: boolean;
  /** Time asked for on the last playing frame (null: it was not playing). */
  at: number | null;
  /** Time the clock is held on at Play while this element starts (null: not held). */
  held: number | null;
  /** The rate is being nudged (elements with sound: see NUDGE_ON). */
  nudging: boolean;
  /** The browser refused to play it (no gesture from the person yet). */
  blocked: boolean;
}

export function follower<E extends HTMLMediaElement>(el: E, nudge = NUDGE): Follower<E> {
  const f: Follower<E> = { el, seekingTo: null, nudge, waiting: false, mark: null, markAt: 0, learns: false, at: null, held: null, nudging: false, blocked: false };
  el.addEventListener("seeked", () => {
    f.seekingTo = null;
  });
  return f;
}

/** The element got another file: nothing asked of the old one counts. */
export function reset(f: Follower): void {
  f.seekingTo = null;
  f.waiting = false;
  f.learns = false;
  f.nudging = false;
}

/** Paused on `target` (the paused preview, a clip about to start). */
export function rest(f: Follower, target: number, tolerance: number): void {
  f.waiting = false;
  f.learns = false;
  f.nudging = false;
  f.at = null;
  f.held = null;
  if (!f.el.paused) f.el.pause();
  seekTo(f, target, tolerance);
}

/** Playing along the clock, which asks for `target` now; `rate` is media seconds per second of wall time: the clip's speed times the preview's rate. */
export function follow(f: Follower, target: number, tolerance: number, rate: number, leads: Leads, now: number): void {
  const el = f.el;
  const jumped = f.at !== null && Math.abs(target - f.at) / rate > JUMP;
  f.at = target;
  f.held = null;
  if (el.paused) {
    // Resting on this frame already (the paused preview put it there): it starts as it is.
    start(f, target, tolerance, rate, now);
    return;
  }
  // Where it was going is no longer wanted.
  if (jumped) {
    catchUp(f, target, rate, leads, now);
    return;
  }
  // A start or a seek on its way is left to finish: asking again would start it over, and an
  // element slower than the clock would never show a frame.
  if (f.waiting && !runs(f, rate, now)) return;
  if (el.seeking || el.readyState < 1) return;
  // Drift in clock seconds (the media runs `rate` times as fast).
  const drift = (el.currentTime - target) / rate;
  if (f.learns) {
    // The catch-up seek runs again `drift` away from the clock: the next one aims that much better.
    f.learns = false;
    if (el.muted) leads.muted = Math.min(MAX_LEAD, Math.max(0, leads.muted - drift));
    else leads.audible = Math.min(MAX_LEAD, Math.max(0, leads.audible - drift));
  }
  if (Math.abs(drift) > HARD_DRIFT) {
    catchUp(f, target, rate, leads, now);
    return;
  }
  if (!el.muted) {
    const off = Math.abs(drift);
    f.nudging = f.nudging ? off >= NUDGE_OFF : off > NUDGE_ON;
    if (!f.nudging) {
      setRate(el, rate);
      return;
    }
  }
  setRate(el, (rate * Math.round(Math.min(1.05, Math.max(0.95, 1 - drift * 0.5)) * RATE_STEPS)) / RATE_STEPS);
}

/**
 * At Play, with the clock held on `target`: starts the element and returns the clock seconds it
 * has run since, or null while it does not run yet.
 */
export function prime(f: Follower, target: number, tolerance: number, rate: number, now: number): number | null {
  const el = f.el;
  f.at = null;
  if (f.held === null || Math.abs(target - f.held) > 1e-6 || el.paused) {
    // Also when the person moved the playhead meanwhile: it starts again from there.
    if (!el.paused) el.pause();
    f.held = target;
    start(f, target, tolerance, rate, now);
    // Refused by the browser, broken, or at its end: the clock does not wait for it.
    return f.blocked || el.error || el.ended ? 0 : null;
  }
  if (f.waiting && !runs(f, rate, now)) return null;
  return Math.max(0, (el.currentTime - target) / rate);
}

/**
 * Holds the clock at Play until the elements with sound run. They take long to start (the
 * sound output has to), the silent ones start at once: a clock that left without them would
 * find them late, and catching up costs each a seek that stops the sound again.
 *
 * Each frame while held: `open()`, the pools `note()` what `prime()` said of each element with
 * sound, then `settle()` says whether the clock may go and from how far ahead.
 */
export class StartGate {
  private since = 0;
  private waiting = 0;
  private ahead = 0;

  /** The clock is held from now on. */
  hold(now: number): void {
    this.since = now;
  }

  open(): this {
    this.waiting = 0;
    this.ahead = 0;
    return this;
  }

  note(ran: number | null): void {
    if (ran === null) this.waiting++;
    else if (ran > this.ahead) this.ahead = ran;
  }

  /**
   * Clock seconds to start ahead of the held time (the element that ran the most since: the
   * others catch up, it has the picture or the sound already going), or null to keep waiting.
   */
  settle(now: number): number | null {
    return this.waiting === 0 || now - this.since > START_TIMEOUT_MS ? this.ahead : null;
  }
}

function start(f: Follower, target: number, tolerance: number, rate: number, now: number): void {
  const el = f.el;
  // Close enough (the clock just left its hold a little ahead): it starts from where it rests
  // and is nudged, which costs less than a seek. One the browser refuses to play only shows
  // frames by seeking, so that one goes to the exact time.
  seekTo(f, target, f.blocked ? tolerance : Math.max(tolerance, HARD_DRIFT * rate));
  setRate(el, rate);
  f.nudging = false;
  f.learns = false;
  expect(f, now);
  const played = el.play();
  // Autoplay refused: the clock keeps going, frames follow by seeking. (A play interrupted by a
  // pause also rejects: that one is not a refusal.)
  played?.then(
    () => {
      f.blocked = false;
    },
    (e: unknown) => {
      if ((e as { name?: string } | null)?.name === "NotAllowedError") f.blocked = true;
    },
  );
}

/**
 * One jump, while playing, to where the clock will be when the element runs again: a seek to
 * where the clock is now runs again late by the time it took, and when that is more than
 * HARD_DRIFT the element would seek again and again.
 */
function catchUp(f: Follower, target: number, rate: number, leads: Leads, now: number): void {
  const el = f.el;
  const end = Number.isFinite(el.duration) ? el.duration : Infinity;
  const lead = el.muted ? leads.muted : leads.audible;
  f.seekingTo = Math.min(target + lead * rate, Math.max(target, end - f.nudge));
  el.currentTime = f.seekingTo + f.nudge;
  setRate(el, rate);
  f.nudging = false;
  expect(f, now);
  f.learns = true;
}

function expect(f: Follower, now: number): void {
  f.waiting = true;
  f.mark = null;
  f.markAt = now;
}

/** True once the element runs again after its start or seek, or has had its time to. */
function runs(f: Follower, rate: number, now: number): boolean {
  const el = f.el;
  if (el.seeking || el.readyState < 1) return false;
  if (f.mark === null) {
    f.mark = el.currentTime;
    f.markAt = now;
    return false;
  }
  if (el.currentTime - f.mark >= RUNNING * Math.max(1, rate)) {
    f.waiting = false;
    return true;
  }
  if (now - f.markAt > RESUME_TIMEOUT_MS) {
    // Stalled (loading, a broken file): where it stopped says nothing about its seeks.
    f.waiting = false;
    f.learns = false;
    return true;
  }
  return false;
}

function seekTo(f: Follower, target: number, tolerance: number): void {
  const el = f.el;
  if (f.seekingTo !== null && Math.abs(f.seekingTo - target) <= tolerance + 1e-4) return;
  // `currentTime` reads back with the nudge of the seek that put it there.
  if (f.seekingTo === null && Math.abs(el.currentTime - target) <= tolerance + f.nudge + 1e-4 && el.readyState >= 1) return;
  f.seekingTo = target;
  el.currentTime = target + f.nudge;
}

function setRate(el: HTMLMediaElement, rate: number): void {
  if (el.playbackRate !== rate) el.playbackRate = rate;
}
