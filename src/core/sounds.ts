/**
 * Sounds made to order (ElevenLabs): sound effects and music from a
 * description. Pure, no Node: the Sounds tab and the server share it.
 *
 * EVERYTHING this app assumes about ElevenLabs' two endpoints lives in this
 * file: the paths, the field names, the models, the limits and the cost. None
 * of it could be checked against ElevenLabs' own documentation when it was
 * written (it came from a web search): when a call is refused or a figure is
 * wrong, this is the one place to correct.
 *
 *   POST /v1/sound-generation   { text, duration_seconds?, prompt_influence }             → audio bytes
 *   POST /v1/music              { prompt, music_length_ms, force_instrumental }           → audio bytes
 *
 * Neither request names a model (`model_id`): ElevenLabs then uses its current one.
 */

export type SoundKind = "effect" | "music";

/** UNVERIFIED (see the header): the sound effect endpoint, its model, fields and limits. */
export const EFFECT_API = {
  path: "/v1/sound-generation",
  // No model is named: ElevenLabs' current one is used (a name that is retired, or wrong, would refuse every request).
  /** Seconds a generated effect may last when a duration is asked for. */
  minSeconds: 0.5,
  maxSeconds: 30,
  /** How closely the sound follows the words (0 to 1); ElevenLabs' own default. */
  influence: 0.3,
  /** Our own cap on the description, not ElevenLabs'. */
  maxChars: 450,
} as const;

/** UNVERIFIED (see the header): the music endpoint, its model, fields and limits. */
export const MUSIC_API = {
  path: "/v1/music",
  // No model is named: ElevenLabs' current one is used (its examples name both `music_v1` and `music_v2`).
  /** Seconds a generated song may last. */
  minSeconds: 3,
  maxSeconds: 600,
  /** Our own cap on the description, not ElevenLabs'. */
  maxChars: 2000,
} as const;

/** Both answer MP3; asked for by name so the file's extension is always right. */
export const SOUND_FORMAT = "mp3_44100_128";

/**
 * ESTIMATES, UNVERIFIED: what a request costs in ElevenLabs credits. An effect
 * with a duration is charged by the second, one with the duration left to
 * ElevenLabs a fixed amount; music by the second. The interface always shows
 * them as "about".
 */
export const EFFECT_CREDITS_PER_SECOND = 40;
export const EFFECT_CREDITS_AUTO = 200;
export const MUSIC_CREDITS_PER_SECOND = 25;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const round1 = (v: number) => Math.round(v * 10) / 10;

/** A duration the effect endpoint takes; undefined: ElevenLabs chooses it from the description. */
export function effectSeconds(seconds: number | undefined | null): number | undefined {
  if (seconds === undefined || seconds === null || !Number.isFinite(seconds) || seconds <= 0) return undefined;
  return round1(clamp(seconds, EFFECT_API.minSeconds, EFFECT_API.maxSeconds));
}

/** A duration the music endpoint takes (whole seconds). */
export function musicSeconds(seconds: number | undefined | null): number {
  const s = seconds !== undefined && seconds !== null && Number.isFinite(seconds) && seconds > 0 ? seconds : 30;
  return Math.round(clamp(s, MUSIC_API.minSeconds, MUSIC_API.maxSeconds));
}

export interface EffectAsk {
  text: string;
  /** Seconds; none: automatic. */
  seconds?: number;
  /** 0 to 1: how literally the words are followed. */
  influence?: number;
}
export interface MusicAsk {
  prompt: string;
  seconds?: number;
  /** No singing (the default). */
  instrumental?: boolean;
}

/** A sound made (or found again). */
export interface MadeSound {
  /** The request's id: the same request gives the same sound. */
  id: string;
  kind: SoundKind;
  /** Where it is in the resources folder (relative, with "/"). */
  path: string;
  /** What was asked for. */
  text: string;
  take: number;
  /** The duration asked for; undefined: ElevenLabs chose it. */
  seconds?: number;
  /** About how many credits it cost; 0 when it was already made. */
  credits: number;
  /** True when nothing was asked of ElevenLabs. */
  cached: boolean;
}

/** One request to ElevenLabs: where it goes and what it carries. */
export interface SoundRequest {
  kind: SoundKind;
  path: string;
  query: string;
  body: Record<string, unknown>;
  /** The duration asked for; undefined: left to ElevenLabs. */
  seconds?: number;
}

const cleanText = (s: string, max: number) => s.replace(/\s+/g, " ").trim().slice(0, max);

/** The request of a sound effect (field names: see `EFFECT_API`). */
export function effectRequest(a: EffectAsk): SoundRequest {
  const seconds = effectSeconds(a.seconds);
  const influence = a.influence !== undefined && Number.isFinite(a.influence) ? clamp(a.influence, 0, 1) : EFFECT_API.influence;
  return {
    kind: "effect",
    path: EFFECT_API.path,
    query: `output_format=${SOUND_FORMAT}`,
    body: { text: cleanText(a.text, EFFECT_API.maxChars), ...(seconds !== undefined ? { duration_seconds: seconds } : {}), prompt_influence: influence },
    seconds,
  };
}

/** The request of a song (field names: see `MUSIC_API`). */
export function musicRequest(a: MusicAsk): SoundRequest {
  const seconds = musicSeconds(a.seconds);
  return {
    kind: "music",
    path: MUSIC_API.path,
    query: `output_format=${SOUND_FORMAT}`,
    body: { prompt: cleanText(a.prompt, MUSIC_API.maxChars), music_length_ms: seconds * 1000, force_instrumental: a.instrumental !== false },
    seconds,
  };
}

/** About how many credits an effect costs (see the estimates above). */
export function effectCredits(seconds: number | undefined | null): number {
  const s = effectSeconds(seconds);
  return s === undefined ? EFFECT_CREDITS_AUTO : Math.ceil(s * EFFECT_CREDITS_PER_SECOND);
}

/** About how many credits a song costs (see the estimates above). */
export function musicCredits(seconds: number | undefined | null): number {
  return Math.ceil(musicSeconds(seconds) * MUSIC_CREDITS_PER_SECOND);
}

/** About how many credits a request costs. */
export const requestCredits = (r: SoundRequest): number => (r.kind === "music" ? musicCredits(r.seconds) : effectCredits(r.seconds));

/**
 * The shortcuts of the Effects face: a click writes the description. The
 * descriptions are English (what the model follows best); the labels are in
 * the interface's language (`sounds.chip.<id>`).
 */
export const EFFECT_CHIPS = [
  { id: "whoosh", prompt: "Fast cinematic whoosh, air rushing past, short" },
  { id: "pop", prompt: "Soft bubbly pop, clean and short, for text appearing on screen" },
  { id: "click", prompt: "Crisp interface click, a single short tap" },
  { id: "riser", prompt: "Tension riser building up to a hit, cinematic" },
  { id: "impact", prompt: "Deep cinematic impact, low boom with a short tail" },
  { id: "applause", prompt: "Small audience applause and cheering" },
] as const;
export type EffectChipId = (typeof EFFECT_CHIPS)[number]["id"];

/** A file name from a description: letters, digits, spaces, `-` and `_` (safe on Windows and the Mac). */
export function soundFileBase(text: string): string {
  return text
    .normalize("NFC")
    .replace(/[^\p{L}\p{N} _-]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 48)
    .trim();
}
