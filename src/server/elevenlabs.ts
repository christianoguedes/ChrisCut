/**
 * ElevenLabs Speech-to-Text (Scribe): verbatim transcription with word timings
 * and tagged audio events, through the user's list of API keys.
 *
 * Keys are tried in order. A key that is out of credits, invalid, without
 * permission or rate limited (HTTP 401/402/403/429) gets `lastError` and the
 * next key is tried; a server error (5xx) is retried once with the same key
 * before moving on. Success clears the key's error and sets `lastUsedAt`.
 *
 * API: POST https://api.elevenlabs.io/v1/speech-to-text, header `xi-api-key`,
 * multipart form (model_id, file, timestamps_granularity=word,
 * tag_audio_events=true, diarize=true, language_code optional). Response words
 * have type "word" | "spacing" | "audio_event" and, with diarize, a
 * `speaker_id` ("speaker_0", "speaker_1"…): who says the word.
 */
import type { TranscriptWord } from "../core/transcript.js";
import { netFetch } from "./net.js";
import type { ElevenLabsKey, UserSettings } from "./settings.js";
import { fmtNumber, t } from "../i18n/index.js";

export const ELEVENLABS_API = "https://api.elevenlabs.io";
/**
 * Scribe model used for transcription. Named, not left to ElevenLabs' redirect
 * of older ids: the transcript records the model that really read the file.
 */
export const SCRIBE_MODEL = "scribe_v3";

export type ElevenFetch = typeof netFetch;

/** Read at call time, so it follows the interface language. */
export const noKeysMessage = (): string => t("eleven.noKey");

/** A failed ElevenLabs call. `nextKey`: another key may work (credits, invalid key, permission, rate limit). */
export class ElevenLabsError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly nextKey: boolean,
  ) {
    super(message);
    this.name = "ElevenLabsError";
  }
}

/** Reads ElevenLabs' error body ({detail: {status, message}} or {detail: "..."}) into a short Portuguese reason. */
export async function errorFrom(res: Response, feature: "stt" | "isolation" | "tts" | "sound" = "stt"): Promise<ElevenLabsError> {
  let status = "";
  let message = "";
  try {
    const body = (await res.json()) as { detail?: unknown };
    const d = body?.detail;
    if (typeof d === "string") message = d;
    else if (d && typeof d === "object") {
      status = String((d as { status?: unknown }).status ?? "");
      message = String((d as { message?: unknown }).message ?? "");
    }
  } catch {
    /* not JSON */
  }
  const s = res.status;
  // A Library voice on the Free plan answers 402 too: that is the plan, not the credits.
  if (feature === "tts" && (s === 402 || s === 403) && /paid_plan|library|shared voice|subscription|upgrade/i.test(status + " " + message) && !/quota|credit|insufficient/i.test(status + " " + message))
    return new ElevenLabsError(t("eleven.paidVoice"), s, true);
  // Music and sound effects are not in every plan: that is the plan too.
  if (feature === "sound" && (s === 402 || s === 403) && /paid_plan|subscription|upgrade|not available|plan/i.test(status + " " + message) && !/quota|credit|insufficient/i.test(status + " " + message))
    return new ElevenLabsError(t("sounds.errPlan"), s, true);
  const quota = s === 402 || /quota|credit|insufficient|payment/i.test(status + " " + message);
  if (quota) return new ElevenLabsError(t("eleven.noCredits"), s, true);
  if (s === 401 && /missing_permissions|permission/i.test(status + message)) return new ElevenLabsError(t(feature === "isolation" ? "eleven.noIsolation" : feature === "tts" ? "eleven.noTts" : feature === "sound" ? "sounds.errPermission" : "eleven.noStt"), s, true);
  if (s === 401) return new ElevenLabsError(t("eleven.invalid"), s, true);
  if (s === 403) return new ElevenLabsError(t("eleven.noPerm", { message: message ? `: ${message.slice(0, 120)}` : "" }), s, true);
  if (s === 429) return new ElevenLabsError(t(feature === "sound" ? "sounds.errRate" : "eleven.rate"), s, true);
  if (s >= 500) return new ElevenLabsError(t("eleven.server", { status: s }), s, false);
  return new ElevenLabsError(t("eleven.refused", { status: s, message: message ? `: ${message.slice(0, 200)}` : "" }), s, false);
}

/**
 * Runs `call` with each key in order until one works (see the module comment).
 * Throws the clear "no keys" message when the list is empty, and a summary of
 * every key's failure when none worked.
 */
export async function withKeyFailover<T>(settings: UserSettings, call: (key: ElevenLabsKey) => Promise<T>, signal?: AbortSignal, feature: "stt" | "tts" | "sound" = "stt"): Promise<T> {
  const keys = settings.elevenLabsKeys;
  if (!keys.length) throw new Error(noKeysMessage());
  const failures: string[] = [];
  for (const k of keys) {
    for (let attempt = 0; ; attempt++) {
      signal?.throwIfAborted();
      try {
        const out = await call(k);
        await settings.markElevenLabsKey(k.id, { ok: true });
        return out;
      } catch (e) {
        if (!(e instanceof ElevenLabsError)) throw e;
        if (e.status >= 500 && attempt === 0) continue; // once more with the same key
        if (!e.nextKey && e.status < 500) throw new Error(t(feature === "tts" ? "eleven.ttsError" : feature === "sound" ? "sounds.error" : "eleven.error", { message: e.message }));
        await settings.markElevenLabsKey(k.id, { error: e.message });
        failures.push(`${k.label ?? `…${k.key.slice(-4)}`}: ${e.message}`);
        break;
      }
    }
  }
  throw new Error(t("eleven.allFailed", { errors: failures.join("; ") }));
}

/** multipart/form-data body (built by hand: works with both fetch implementations). */
export function multipart(fields: Record<string, string>, file: { name: string; type: string; data: Uint8Array }, fileField = "file"): { body: Uint8Array; contentType: string } {
  const boundary = `----chris${Math.random().toString(16).slice(2)}${Date.now().toString(16)}`;
  const parts: Buffer[] = [];
  for (const [k, v] of Object.entries(fields)) parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`, "utf8"));
  parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${fileField}"; filename="${file.name}"\r\nContent-Type: ${file.type}\r\n\r\n`, "utf8"));
  parts.push(Buffer.from(file.data));
  parts.push(Buffer.from(`\r\n--${boundary}--\r\n`, "utf8"));
  return { body: Buffer.concat(parts), contentType: `multipart/form-data; boundary=${boundary}` };
}

interface ScribeResponse {
  language_code?: string;
  language_probability?: number;
  text?: string;
  words?: { text: string; start?: number; end?: number; type?: string; speaker_id?: string }[];
}

export interface ScribeResult {
  language: string;
  words: TranscriptWord[];
  model: string;
}

/** Turns Scribe's words into transcript words: spacing dropped, audio events → "event", ids renumbered. */
export function scribeWords(r: ScribeResponse): TranscriptWord[] {
  const out: TranscriptWord[] = [];
  for (const w of r.words ?? []) {
    if (w.type === "spacing") continue;
    const text = String(w.text ?? "").trim();
    if (!text || typeof w.start !== "number" || typeof w.end !== "number") continue;
    const word: TranscriptWord = { id: out.length, text, start: w.start, end: Math.max(w.start, w.end), type: w.type === "audio_event" ? "event" : "word" };
    if (w.speaker_id) word.speaker = w.speaker_id;
    out.push(word);
  }
  return out;
}

/** One transcription call with one key. */
export async function scribe(
  fetchFn: ElevenFetch,
  key: string,
  audio: { name: string; type: string; data: Uint8Array },
  o: { language?: string; signal?: AbortSignal } = {},
): Promise<ScribeResult> {
  // diarize: who says each word (the Text screen's people, "Who speaks" of the auto reframe).
  const fields: Record<string, string> = { model_id: SCRIBE_MODEL, timestamps_granularity: "word", tag_audio_events: "true", diarize: "true" };
  if (o.language) fields.language_code = o.language;
  const { body, contentType } = multipart(fields, audio);
  const res = await fetchFn(`${ELEVENLABS_API}/v1/speech-to-text`, {
    method: "POST",
    headers: { "xi-api-key": key, "content-type": contentType, accept: "application/json" },
    body,
    signal: o.signal,
  });
  if (!res.ok) throw await errorFrom(res);
  const json = (await res.json()) as ScribeResponse;
  return { language: json.language_code ?? o.language ?? "", words: scribeWords(json), model: SCRIBE_MODEL };
}

/**
 * Voice Isolator ("Improve voice", online): POST /v1/audio-isolation with the
 * sound in the multipart field `audio`; answers the cleaned sound (MP3).
 * Uses the account's credits, by the minute.
 */
export async function isolateVoice(fetchFn: ElevenFetch, key: string, audio: { name: string; type: string; data: Uint8Array }, signal?: AbortSignal): Promise<Uint8Array> {
  const { body, contentType } = multipart({}, audio, "audio");
  const res = await fetchFn(`${ELEVENLABS_API}/v1/audio-isolation`, {
    method: "POST",
    headers: { "xi-api-key": key, "content-type": contentType, accept: "audio/mpeg" },
    body,
    signal,
  });
  if (!res.ok) throw await errorFrom(res, "isolation");
  return new Uint8Array(await res.arrayBuffer());
}

/** Cheap check of a key: its subscription (credits used / limit). */
export async function checkElevenLabsKey(fetchFn: ElevenFetch, key: string): Promise<{ detail?: string }> {
  const res = await fetchFn(`${ELEVENLABS_API}/v1/user/subscription`, { headers: { "xi-api-key": key, accept: "application/json" } });
  if (!res.ok) {
    const e = await errorFrom(res);
    // A key limited to Speech to Text cannot read the subscription, but it is valid.
    if (e.message === t("eleven.noStt") || e.message.startsWith(t("eleven.noPerm", { message: "" }))) return { detail: t("eleven.validNoRead") };
    throw e;
  }
  const s = (await res.json()) as { character_count?: number; character_limit?: number; tier?: string };
  if (typeof s.character_count === "number" && typeof s.character_limit === "number") {
    const left = Math.max(0, s.character_limit - s.character_count);
    const fmt = (n: number) => fmtNumber(n);
    return { detail: t("eleven.credits", { left: fmt(left), total: fmt(s.character_limit), plan: s.tier ? t("eleven.plan", { tier: s.tier }) : "" }) };
  }
  return {};
}
