/**
 * Loudness (pure, also in the browser): the numbers and rules shared by
 * "Standard volume" of the render and "Level volume" of a clip.
 *
 * Loudness is measured by ffmpeg's `ebur128` (ITU-R BS.1770, in LUFS: the
 * unit the video sites normalize to). Both features apply ONE constant gain:
 * nothing is compressed, so the balance between voice and music, the fades
 * and the ducking stay exactly as edited.
 *
 * - Standard volume (render): the finished mix is measured and brought to
 *   `LOUDNESS_TARGET` (-14 LUFS, what YouTube, Instagram, TikTok and Spotify
 *   play at). When the gain would push a peak over `PEAK_CEILING`, a limiter
 *   holds the peaks there (only those instants are touched). A mix is never
 *   raised more than `MAX_MASTER_BOOST`: a very quiet one ends under the
 *   target and the result says so (`capped`).
 * - Level volume (clip): the clip's FILE is measured once and the clip plays
 *   at `LEVEL_TARGET`. The gain is stored on the clip (`audio.level.gain`, dB)
 *   so the preview, the timeline and the render need no measurement, and a
 *   project opened elsewhere sounds the same. It never clips: the gain stops
 *   where the file's loudest peak would pass `PEAK_CEILING`.
 */

import type { Clip, Project } from "../schema/project.js";

/** Loudness of a finished video (LUFS, integrated). */
export const LOUDNESS_TARGET = -14;
/** Loudness a levelled clip plays at (LUFS): speech two units under the finished mix, which leaves room for music over it. */
export const LEVEL_TARGET = -16;
/** No peak goes over this (dBFS). */
export const PEAK_CEILING = -1;
/** Most a gain moves the sound, up or down (dB). */
export const MAX_LOUDNESS_GAIN = 24;
/**
 * Most "Standard volume" raises a finished mix (dB). A mix that needs more is
 * a recording's room noise or a mix set far too low: +24 dB on it made the
 * hiss as loud as a voice. It goes up this much and the render says it stopped.
 */
export const MAX_MASTER_BOOST = 12;
/** Under this (LUFS) there is nothing to measure: silence, or noise nobody wants made loud. */
export const LOUDNESS_FLOOR = -50;

export interface LoudnessMeasure {
  /** Integrated loudness (LUFS); null when the sound is silent or too short to measure. */
  lufs: number | null;
  /** Highest peak (dBFS, true peak); null when unknown. */
  peak: number | null;
}

const round1 = (x: number) => Math.round(x * 10) / 10;
const clamp = (x: number) => Math.max(-MAX_LOUDNESS_GAIN, Math.min(MAX_LOUDNESS_GAIN, x));

/** dB → linear factor. */
export function dbToFactor(db: number): number {
  return 10 ** (db / 20);
}

/** True when the measure says something can be heard. */
export function measurable(m: LoudnessMeasure): m is { lufs: number; peak: number | null } {
  return m.lufs !== null && Number.isFinite(m.lufs) && m.lufs > LOUDNESS_FLOOR;
}

/**
 * The one gain (dB) that brings a finished mix to `target`, and whether a
 * limiter must hold the peaks. Silence gets no gain. `capped`: the mix is so
 * quiet that the gain stopped at `MAX_MASTER_BOOST`, short of the target.
 */
export function masterGain(m: LoudnessMeasure, target = LOUDNESS_TARGET): { gain: number; limit: boolean; capped?: true } {
  if (!measurable(m)) return { gain: 0, limit: false };
  const asked = round1(target - m.lufs);
  const gain = round1(Math.min(clamp(asked), MAX_MASTER_BOOST));
  // Peak unknown: limit whenever the sound goes up.
  return { gain, limit: m.peak === null ? gain > 0 : m.peak + gain > PEAK_CEILING, ...(asked > MAX_MASTER_BOOST ? { capped: true as const } : {}) };
}

/**
 * The gain (dB) of "Level volume" for a clip of a file with this measure: up
 * or down to `LEVEL_TARGET`, never past the point where the file's loudest
 * peak would clip. 0 for silence.
 */
export function levelGain(m: LoudnessMeasure, target = LEVEL_TARGET): number {
  if (!measurable(m)) return 0;
  let gain = clamp(target - m.lufs);
  if (gain > 0 && m.peak !== null) gain = Math.max(0, Math.min(gain, PEAK_CEILING - m.peak));
  return round1(gain);
}

/**
 * Reads the summary ffmpeg's `ebur128=peak=true` prints at the end of a run
 * (the last one, when the log holds several):
 *
 *   Integrated loudness:
 *     I:         -23.0 LUFS
 *   True peak:
 *     Peak:       -5.1 dBFS
 *
 * Null when there is no summary (no sound was read).
 */
export function parseEbur128(log: string): LoudnessMeasure | null {
  const at = log.lastIndexOf("Integrated loudness:");
  if (at < 0) return null;
  const tail = log.slice(at);
  const num = (re: RegExp): number | null => {
    const m = re.exec(tail);
    if (!m) return null;
    const v = Number(m[1]);
    return Number.isFinite(v) ? v : null;
  };
  const i = num(/\bI:\s*(-?\d+(?:\.\d+)?|-?inf|nan)\s*LUFS/i);
  const peak = num(/\bPeak:\s*(-?\d+(?:\.\d+)?|-?inf|nan)\s*dBFS/i);
  // ebur128 reports -70 LUFS for silence (its absolute gate).
  return { lufs: i !== null && i > -70 ? i : null, peak };
}

/** "+5.8 dB", "−3.0 dB" (a real minus sign), for a badge. */
export function gainLabel(db: number): string {
  const v = Math.abs(db).toFixed(1);
  return `${db < -0.04 ? "−" : "+"}${v} dB`;
}

// ---------------------------------------------------------------- "Level volume" on clips


/** A clip "Level volume" can act on: sound from a video or audio file, not muted. */
export function levelApplies(p: Pick<Project, "assets">, c: Clip): boolean {
  const a = p.assets.find((x) => x.id === c.asset);
  return !!a && (a.type === "video" || a.type === "audio") && !c.audio.muted;
}

/**
 * Turns "Level volume" on for these clips, each with the gain of its file's
 * measure (`measures`: by asset id). A clip whose file has no measure, or
 * nothing to hear, is left as it is and listed in `skipped`. The same project
 * when nothing changes.
 */
export function applyLevel(p: Project, clipIds: readonly string[], measures: Readonly<Record<string, LoudnessMeasure | undefined>>): { project: Project; levelled: { clip: string; gain: number; lufs: number }[]; skipped: string[] } {
  const want = new Set(clipIds);
  const levelled: { clip: string; gain: number; lufs: number }[] = [];
  const skipped: string[] = [];
  let changed = false;
  const clips = p.clips.map((c) => {
    if (!want.has(c.id)) return c;
    const m = measures[c.asset];
    if (!m || !measurable(m) || !levelApplies(p, c)) {
      skipped.push(c.id);
      return c;
    }
    const level = { gain: levelGain(m), lufs: Math.round(m.lufs * 10) / 10 };
    levelled.push({ clip: c.id, ...level });
    if (c.audio.level?.gain === level.gain && c.audio.level?.lufs === level.lufs) return c;
    changed = true;
    return { ...c, audio: { ...c.audio, level } };
  });
  return { project: changed ? { ...p, clips } : p, levelled, skipped };
}

/** Turns "Level volume" off for these clips. The same project when none had it. */
export function removeLevel(p: Project, clipIds: readonly string[]): Project {
  const want = new Set(clipIds);
  if (!p.clips.some((c) => want.has(c.id) && c.audio.level)) return p;
  return {
    ...p,
    clips: p.clips.map((c) => {
      if (!want.has(c.id) || !c.audio.level) return c;
      const { level: _level, ...audio } = c.audio;
      return { ...c, audio };
    }),
  };
}
