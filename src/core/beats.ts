/**
 * The beats of a piece of music, from its sound alone: tempo (BPM), the time
 * of each beat and a guess of the bar's first beat. Plain signal processing,
 * no model and no dependency. Pure: no Node imports.
 *
 * How (the classic recipe, Ellis 2007 "Beat tracking by dynamic programming"):
 *   1. onset strength: the spectral flux of the sound (how much louder each
 *      frequency got since the last frame, summed), 100 values per second,
 *      with the slow level taken out (`OnsetAnalyzer`);
 *   2. tempo: the lag at which that curve best repeats (autocorrelation),
 *      weighted towards 120 BPM, then sharpened with the lag's multiples;
 *   3. beats: the sequence of instants, about one period apart, that collects
 *      the most onset strength (dynamic programming), trimmed where the music
 *      has not started or has ended.
 *
 * Limits, to be honest about what comes out:
 *   - one tempo for the whole range analysed. A song that changes tempo, a live
 *     take that drifts a lot or rubato gives wrong beats: analyse the parts
 *     separately. Small drift (a drummer) is followed.
 *   - half and double time are ambiguous by nature: a 70 BPM ballad may come out
 *     as 140, a 170 BPM track as 85. The answer is the reading nearest 120 BPM
 *     that the sound supports (tempos from 50 to 220 BPM are considered).
 *   - it needs percussive onsets. Pads, drones, solo voice, speech and noise have
 *     no beat to find: `confidence` says so (near 0) and the beats are then
 *     meaningless; callers must not present them as truth (`BEAT_MIN_CONFIDENCE`).
 *   - beat times are good to about ±20 ms (the frame is 10 ms, the analysis
 *     window 32 ms), enough to cut on, not to quantize audio.
 *   - the downbeat is a guess that assumes 4/4 and a bar that starts on the
 *     beat with the most bass; it is absent when no phase stands out, and wrong
 *     for 3/4, 6/8 or music whose bass plays off the one.
 */

/** Onset-strength values per second. */
export const ONSET_RATE = 100;
/** Sample rate the server decodes at (any rate works; this one keeps a one-hour file small). */
export const BEAT_SAMPLE_RATE = 16000;
/** Below this confidence there is no steady beat: do not use the beat times. */
export const BEAT_MIN_CONFIDENCE = 0.25;
const MIN_BPM = 50;
const MAX_BPM = 220;
/** How firmly the beats keep the tempo (Ellis' "tightness"). */
const TIGHTNESS = 100;

export interface OnsetEnvelope {
  /** Values per second. */
  rate: number;
  /** Onset strength per frame: 0 where nothing new sounds; unit standard deviation. */
  strength: Float32Array;
  /** How loud the bass (below ~150 Hz) is in each frame, for the downbeat guess. */
  low: Float32Array;
  /** Time (s) of frame 0's value; frame i is at `offset + i / rate`. */
  offset: number;
}

export interface BeatResult {
  /** Beats per minute (0 when nothing was found). */
  bpm: number;
  /** 0–1: how regularly the sound repeats at that tempo. Below `BEAT_MIN_CONFIDENCE`: no steady beat. */
  confidence: number;
  /** Time of each beat, seconds from the start of the sound analysed. */
  beats: number[];
  /** Index in `beats` of the first beat guessed to start a bar (every 4th from there); absent: no guess. */
  downbeat?: number;
}

/** Smallest power of two ≥ n. */
const pow2 = (n: number): number => 2 ** Math.ceil(Math.log2(n));

/**
 * Onset strength of a mono sound, fed in pieces (a decoder's stream): the
 * whole file never has to be in memory.
 */
export class OnsetAnalyzer {
  private readonly n: number;
  private readonly hop: number;
  private readonly window: Float32Array;
  private readonly cos: Float32Array;
  private readonly sin: Float32Array;
  private readonly rev: Uint32Array;
  private readonly re: Float32Array;
  private readonly im: Float32Array;
  /** The last frame's level per band. */
  private prev: Float32Array | null = null;
  /** Octave bands of the spectrum: `[first bin, bin after the last]`. */
  private readonly bands: [number, number][] = [];
  /** How many of the first bands are bass (below ~150 Hz). */
  private readonly lowBands: number;
  /** Samples waiting for a full frame. */
  private buf: Float32Array;
  private filled = 0;
  private flux: number[] = [];
  private bass: number[] = [];
  /** Sum of every frame's level, for the floor under which a change is not an onset. */
  private level = 0;

  constructor(private readonly sampleRate: number) {
    this.hop = Math.max(1, Math.round(sampleRate / ONSET_RATE));
    this.n = pow2(sampleRate * 0.032);
    const n = this.n;
    this.window = new Float32Array(n);
    for (let i = 0; i < n; i++) this.window[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1));
    this.cos = new Float32Array(n / 2);
    this.sin = new Float32Array(n / 2);
    for (let i = 0; i < n / 2; i++) {
      this.cos[i] = Math.cos((2 * Math.PI * i) / n);
      this.sin[i] = Math.sin((2 * Math.PI * i) / n);
    }
    const bits = Math.log2(n);
    this.rev = new Uint32Array(n);
    for (let i = 0; i < n; i++) {
      let r = 0;
      for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
      this.rev[i] = r;
    }
    this.re = new Float32Array(n);
    this.im = new Float32Array(n);
    this.buf = new Float32Array(n);
    for (let a = 1; a < n / 2; a *= 2) this.bands.push([a, Math.min(n / 2, a * 2)]);
    const lowBin = (150 * n) / sampleRate;
    this.lowBands = Math.max(1, this.bands.filter(([a]) => a <= lowBin).length);
  }

  /** Adds samples: floats in −1…1, or 16-bit integers. */
  push(samples: Float32Array | Int16Array): void {
    const scale = samples instanceof Int16Array ? 1 / 32768 : 1;
    let i = 0;
    while (i < samples.length) {
      const take = Math.min(this.n - this.filled, samples.length - i);
      if (scale === 1) this.buf.set(samples.subarray(i, i + take) as Float32Array, this.filled);
      else for (let k = 0; k < take; k++) this.buf[this.filled + k] = samples[i + k] * scale;
      this.filled += take;
      i += take;
      if (this.filled === this.n) {
        this.frame();
        this.buf.copyWithin(0, this.hop);
        this.filled = this.n - this.hop;
      }
    }
  }

  /** One frame: its spectrum, and how much it grew since the last one. */
  private frame(): void {
    const { n, re, im, rev, cos, sin } = this;
    for (let i = 0; i < n; i++) {
      re[rev[i]] = this.buf[i] * this.window[i];
      im[i] = 0;
    }
    for (let size = 2; size <= n; size *= 2) {
      const half = size / 2;
      const step = n / size;
      for (let start = 0; start < n; start += size) {
        for (let k = 0; k < half; k++) {
          const c = cos[k * step];
          const s = sin[k * step];
          const a = start + k;
          const b = a + half;
          const tr = re[b] * c + im[b] * s;
          const ti = im[b] * c - re[b] * s;
          re[b] = re[a] - tr;
          im[b] = im[a] - ti;
          re[a] += tr;
          im[a] += ti;
        }
      }
    }
    // The level of each octave band (log compressed: a quiet hi-hat counts next to a loud kick).
    // Bands, not bins: a hiss that fills a thousand bins must not outweigh a kick that fills ten.
    const cur = new Float32Array(this.bands.length);
    let level = 0;
    let bass = 0;
    this.bands.forEach(([a, b], k) => {
      let s = 0;
      for (let i = a; i < b; i++) {
        const mag = Math.hypot(re[i], im[i]);
        s += Math.log1p(10 * mag);
        if (k < this.lowBands) bass += mag;
      }
      cur[k] = s / (b - a);
      level += cur[k];
    });
    let f = 0;
    if (this.prev)
      for (let k = 0; k < cur.length; k++) {
        const d = cur[k] - this.prev[k];
        // The bass counts double: the beat is where the kick and the bass play, more often than where the hi-hat does.
        if (d > 0) f += k < this.lowBands ? 2 * d : d;
      }
    this.flux.push(f);
    this.bass.push(bass);
    this.level += level;
    this.prev = cur;
  }

  finish(): OnsetEnvelope {
    const rate = this.sampleRate / this.hop;
    // A steady tone still flickers from frame to frame (up to ~4 % of its level, measured); a real onset is
    // several times that. Changes under 6 % of the sound's mean level are not onsets.
    const floor = (0.06 * this.level) / (this.flux.length || 1);
    return {
      rate,
      strength: normalize(this.flux, rate, floor),
      low: Float32Array.from(this.bass),
      // A sound that starts at sample s shows most in the first frame it is well inside of:
      // about three quarters into the window (calibrated on clicks and kicks, test/beats.test.ts).
      offset: (this.n * 0.75) / this.sampleRate,
    };
  }
}

/** Takes the slow level out (a one-second moving mean), keeps what rises above it, scales to unit deviation. */
function normalize(values: number[], rate: number, floor: number): Float32Array {
  const n = values.length;
  const out = new Float32Array(n);
  if (!n) return out;
  const half = Math.max(1, Math.round(rate / 2));
  const sums = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) sums[i + 1] = sums[i] + values[i];
  let sq = 0;
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - half);
    const b = Math.min(n, i + half + 1);
    const v = values[i] < floor ? 0 : Math.max(0, values[i] - (sums[b] - sums[a]) / (b - a));
    out[i] = v;
    sq += v * v;
  }
  const sd = Math.sqrt(sq / n);
  if (sd > 1e-9) for (let i = 0; i < n; i++) out[i] /= sd;
  return out;
}

/** The onset strength of a whole sound held in memory. */
export function onsetEnvelope(pcm: Float32Array | Int16Array, sampleRate: number): OnsetEnvelope {
  const a = new OnsetAnalyzer(sampleRate);
  a.push(pcm);
  return a.finish();
}

/** Autocorrelation of x (mean removed) at lags 0…maxLag, each over the samples it has, relative to lag 0. */
function autocorrelation(x: Float32Array, maxLag: number): Float64Array {
  const n = x.length;
  let mean = 0;
  for (let i = 0; i < n; i++) mean += x[i];
  mean /= n || 1;
  const out = new Float64Array(maxLag + 1);
  let zero = 0;
  for (let i = 0; i < n; i++) zero += (x[i] - mean) ** 2;
  zero /= n || 1;
  if (zero < 1e-12) return out;
  for (let lag = 0; lag <= maxLag && lag < n; lag++) {
    let s = 0;
    for (let i = lag; i < n; i++) s += (x[i] - mean) * (x[i - lag] - mean);
    out[lag] = s / (n - lag) / zero;
  }
  return out;
}

/** The peak of `a` within ±reach of `at`: its position (between samples, by a parabola) and height. */
function peakNear(a: Float64Array, at: number, reach: number): { lag: number; value: number } {
  let best = Math.max(1, Math.min(a.length - 2, Math.round(at)));
  for (let i = Math.max(1, Math.round(at - reach)); i <= Math.min(a.length - 2, Math.round(at + reach)); i++) if (a[i] > a[best]) best = i;
  const l = a[best - 1];
  const c = a[best];
  const r = a[best + 1];
  const d = l - 2 * c + r;
  const shift = d < 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (l - r)) / d)) : 0;
  return { lag: best + shift, value: c - 0.25 * (l - r) * shift };
}

/** The beat period (frames, between samples) and how regular the sound is at it. */
function tempo(env: OnsetEnvelope): { period: number; confidence: number } {
  const { strength, rate } = env;
  const minLag = Math.floor((60 / MAX_BPM) * rate);
  const maxLag = Math.ceil((60 / MIN_BPM) * rate);
  if (strength.length < maxLag * 2) return { period: 0, confidence: 0 };
  const acf = autocorrelation(strength, Math.min(strength.length - 1, maxLag * 4 + 2));
  let best = 0;
  let bestScore = -Infinity;
  for (let lag = minLag; lag <= maxLag; lag++) {
    if (acf[lag] < acf[lag - 1] || acf[lag] < acf[lag + 1]) continue; // peaks only
    // A log-normal preference for 120 BPM, one octave wide: decides between half and double time.
    const octaves = Math.log2((60 * rate) / lag / 120);
    const score = acf[lag] * Math.exp(-0.5 * octaves * octaves);
    if (score > bestScore) {
      bestScore = score;
      best = lag;
    }
  }
  if (!best || acf[best] <= 0) return { period: 0, confidence: 0 };
  // A steady beat also repeats after 2, 3 and 4 periods; those peaks place the period more finely than one lag can.
  let period = peakNear(acf, best, 1).lag;
  let sum = Math.max(0, acf[best]);
  let count = 1;
  for (let k = 2; k <= 4; k++) {
    if (k * period + 3 >= acf.length) break;
    const p = peakNear(acf, k * period, 2 + k);
    count++;
    if (p.value <= 0) continue;
    sum += p.value;
    if (p.value > 0.5 * acf[best]) period = p.lag / k;
  }
  return { period, confidence: Math.max(0, Math.min(1, sum / count / 0.6)) };
}

/** The beat frames: the path through the onset curve that keeps the period and collects the most strength. */
function track(strength: Float32Array, period: number): number[] {
  const n = strength.length;
  // The onset curve, smoothed a little so a beat a frame early or late still scores.
  const local = new Float32Array(n);
  const sigma = Math.max(1, period / 32);
  const reach = Math.ceil(sigma * 3);
  const kernel: number[] = [];
  for (let k = -reach; k <= reach; k++) kernel.push(Math.exp(-0.5 * (k / sigma) ** 2));
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let k = -reach; k <= reach; k++) {
      const j = i + k;
      if (j >= 0 && j < n) s += strength[j] * kernel[k + reach];
    }
    local[i] = s;
  }
  const from = Math.round(period * 2);
  const to = Math.max(1, Math.round(period / 2));
  const penalty = new Float32Array(from - to + 1);
  for (let d = to; d <= from; d++) penalty[d - to] = -TIGHTNESS * Math.log(d / period) ** 2;
  const score = new Float32Array(n);
  const back = new Int32Array(n).fill(-1);
  for (let i = 0; i < n; i++) {
    let best = -Infinity;
    let at = -1;
    for (let d = to; d <= from && d <= i; d++) {
      const v = score[i - d] + penalty[d - to];
      if (v > best) {
        best = v;
        at = i - d;
      }
    }
    // The first beats start a path of their own.
    if (at >= 0 && best > 0) {
      score[i] = local[i] + best;
      back[i] = at;
    } else score[i] = local[i];
  }
  // The last beat: the best score in the final period.
  let end = n - 1;
  for (let i = Math.max(0, n - Math.round(period)); i < n; i++) if (score[i] > score[end]) end = i;
  const beats: number[] = [];
  for (let i = end; i >= 0; i = back[i]) beats.push(i);
  beats.reverse();
  // Beats before the music starts or after it ends sit on nothing: drop them.
  let rms = 0;
  for (const b of beats) rms += local[b] ** 2;
  const floor = 0.5 * Math.sqrt(rms / (beats.length || 1));
  let a = 0;
  let z = beats.length;
  while (a < z && local[beats[a]] < floor) a++;
  while (z > a && local[beats[z - 1]] < floor) z--;
  return beats.slice(a, z);
}

/** Tempo, from the beats themselves when there are enough (the slope of beat time over beat number), else from the period. */
function bpmOf(beats: number[], period: number, rate: number): number {
  const n = beats.length;
  if (n >= 8) {
    const mx = (n - 1) / 2;
    const my = beats.reduce((s, b) => s + b, 0) / n;
    let num = 0;
    let den = 0;
    beats.forEach((b, i) => {
      num += (i - mx) * (b - my);
      den += (i - mx) ** 2;
    });
    period = num / den;
  }
  return period > 0 ? (60 * rate) / period : 0;
}

/** Which beat of four starts the bar: the phase with clearly the most bass, in most of the bars. */
function downbeatOf(low: Float32Array, beats: number[]): number | undefined {
  if (beats.length < 16) return undefined;
  // The bass right after each beat (a note rings on; the frame's time is the sound's start).
  const at = beats.map((b) => {
    let v = 0;
    for (let k = Math.max(0, b - 2); k <= Math.min(low.length - 1, b + 8); k++) v = Math.max(v, low[k]);
    return v;
  });
  const sums = [0, 0, 0, 0];
  at.forEach((v, i) => (sums[i % 4] += v));
  const total = sums.reduce((s, v) => s + v, 0);
  const best = sums.indexOf(Math.max(...sums));
  if (total <= 0 || sums[best] < ((total - sums[best]) / 3) * 1.3) return undefined;
  // Not by the sum alone (a few loud hits would do it): the same beat must lead bar after bar.
  let bars = 0;
  let led = 0;
  for (let i = best; i + 3 < at.length; i += 4) {
    bars++;
    if (at[i] > Math.max(at[i + 1], at[i + 2], at[i + 3])) led++;
  }
  return bars >= 3 && led >= bars * 0.6 ? best : undefined;
}

/** Tempo and beats of an onset curve. */
export function trackBeats(env: OnsetEnvelope): BeatResult {
  const { period, confidence } = tempo(env);
  if (!period) return { bpm: 0, confidence: 0, beats: [] };
  const frames = track(env.strength, period);
  const time = (f: number) => Math.round((env.offset + f / env.rate) * 1000) / 1000;
  const out: BeatResult = { bpm: Math.round(bpmOf(frames, period, env.rate) * 10) / 10, confidence: Math.round(confidence * 100) / 100, beats: frames.map(time) };
  const down = confidence >= BEAT_MIN_CONFIDENCE ? downbeatOf(env.low, frames) : undefined;
  if (down !== undefined) out.downbeat = down;
  return out;
}

/** Tempo and beats of a mono sound (floats in −1…1 or 16-bit integers). */
export function findBeats(pcm: Float32Array | Int16Array, sampleRate: number): BeatResult {
  return trackBeats(onsetEnvelope(pcm, sampleRate));
}

/** A clip of the file on the timeline, as far as beats care. */
export interface BeatClip {
  /** Timeline second the clip starts at. */
  start: number;
  /** File seconds it plays (`from` inclusive, `to` exclusive). */
  from: number;
  to: number;
  speed: number;
  /** Played backwards: `to` shows at `start`. */
  reverse?: boolean;
}

/** File beats → timeline times, through the clips that play the file (sorted, no repeats). */
export function beatsOnTimeline(beats: number[], clips: BeatClip[]): number[] {
  const out = new Set<number>();
  for (const c of clips)
    for (const b of beats) {
      if (b < c.from || b >= c.to) continue;
      const at = c.reverse ? c.start + (c.to - b) / (c.speed || 1) : c.start + (b - c.from) / (c.speed || 1);
      out.add(Math.round(at * 1000) / 1000);
    }
  return [...out].sort((a, b) => a - b);
}
