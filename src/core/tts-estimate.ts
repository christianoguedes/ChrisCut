/**
 * How long a narration text takes to say and what it costs, before the voice exists
 * (src/server/tts.ts, and the Edit with AI journey's Narration step in the page).
 *
 * Browser-safe: no Node imports.
 */

/** The text as it is spoken: tone marks (`[calm]`) dropped, spaces folded. */
export const spokenText = (text: string): string => text.replace(/\[[^\]]*\]/g, " ").replace(/\s+/g, " ").trim();
/** Characters per second of an average voice at speed 1 (Portuguese and English alike, close enough to plan). */
export const SPEECH_CPS = 14.5;
/** How long a text takes to say, before the real voice exists. */
export const speechSeconds = (text: string, speed = 1): number => spokenText(text).length / (SPEECH_CPS * speed);
/** Credits a text costs (ElevenLabs: one per character, half on the fast model). */
export const ttsCredits = (text: string, model: "expressive" | "fast"): number => Math.ceil(text.length * (model === "fast" ? 0.5 : 1));
