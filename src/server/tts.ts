/**
 * Text to speech (ElevenLabs) for the narration of an animation, through the
 * keys the person already set up for transcription (Settings › Transcription),
 * with the same failover. The assistant drives it with the `list_voices`,
 * `voice_sample` and `narrate` tools (chat.ts); the browser only plays what
 * they made:
 *
 *   GET  /api/tts/sample/:voiceId  the voice's sample (free: no credits), cached in the settings folder
 *   GET  /tts/:file                a generated speech, cached by content in `.chris-cache/tts` (never paid twice)
 *
 * What the plan allows (December 2026): the Free plan uses the API, but only the
 * account's own and premade voices; shared Voice Library voices need a paid
 * plan (`usable: false` on Free). A key without permission to read the
 * subscription still lists voices (tier unknown).
 */
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Express, Request, Response } from "express";
import { t } from "../i18n/index.js";
import { ELEVENLABS_API, ElevenLabsError, errorFrom, withKeyFailover, type ElevenFetch } from "./elevenlabs.js";
import type { UserSettings } from "./settings.js";

export type TtsVoiceCategory = "own" | "premade" | "library";
export interface TtsVoice {
  id: string;
  name: string;
  category: TtsVoiceCategory;
  /** False when the account's plan cannot use it through the API (a Library voice on Free). */
  usable: boolean;
  hasSample: boolean;
  gender?: string;
  age?: string;
  accent?: string;
  language?: string;
  description?: string;
}
export interface TtsAccount {
  /** `"free"`, `"starter"`, `"creator"`… null when the key cannot read it. */
  tier: string | null;
  used: number | null;
  limit: number | null;
}
export interface TtsVoiceList {
  /** False when no ElevenLabs key is set up. */
  hasKey: boolean;
  account: TtsAccount | null;
  voices: TtsVoice[];
}
export interface TtsWord {
  text: string;
  start: number;
  end: number;
}
export interface TtsResult {
  /** The cache name (`<hash>`): `/tts/<id>.mp3` plays it. */
  id: string;
  seconds: number;
  words: TtsWord[];
  credits: number;
}

/** Text-to-speech models: `expressive` reads tone tags such as `[calm]`, `fast` costs half and ignores them. */
export const TTS_MODELS = { expressive: "eleven_v3", fast: "eleven_flash_v2_5" } as const;
export type TtsModel = keyof typeof TTS_MODELS;
/** The longest text of one request. */
export const TTS_MAX_CHARS = 2000;

/** Text without tone tags (`[excited]`) and extra spaces: what is actually said. */
export const spokenText = (text: string): string => text.replace(/\[[^\]]*\]/g, " ").replace(/\s+/g, " ").trim();
/** Characters per second of an average voice at speed 1 (Portuguese and English alike, close enough to plan). */
export const SPEECH_CPS = 14.5;
/** How long a text takes to say, before the real voice exists. */
export const speechSeconds = (text: string, speed = 1): number => spokenText(text).length / (SPEECH_CPS * speed);
/** Credits a text costs (ElevenLabs: one per character, half on the fast model). */
export const ttsCredits = (text: string, model: TtsModel): number => Math.ceil(text.length * (model === "fast" ? 0.5 : 1));

export const isFreeTier = (tier: string | null | undefined): boolean => !!tier && /^free$/i.test(tier);

/** ElevenLabs' stability for each variation (the expressive model takes only these three). */
export const VARIATION_STABILITY = { creative: 0, natural: 0.5, robust: 1 } as const;

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const HASH = /^[a-f0-9]{24}$/;

type ApiVoice = {
  voice_id: string;
  name?: string;
  category?: string;
  is_owner?: boolean;
  preview_url?: string | null;
  labels?: Record<string, string | undefined>;
  description?: string | null;
  // Shared voices
  gender?: string;
  age?: string;
  accent?: string;
  language?: string;
};

function voiceFrom(v: ApiVoice, category: TtsVoiceCategory, free: boolean): TtsVoice {
  const l = v.labels ?? {};
  const out: TtsVoice = {
    id: v.voice_id,
    name: v.name ?? v.voice_id,
    category,
    usable: !(free && category === "library"),
    hasSample: !!v.preview_url,
  };
  const gender = v.gender ?? l.gender;
  const age = v.age ?? l.age;
  const accent = v.accent ?? l.accent;
  const language = v.language ?? l.language;
  const description = v.description ?? l.description ?? l.descriptive;
  if (gender) out.gender = gender;
  if (age) out.age = age;
  if (accent) out.accent = accent;
  if (language) out.language = language;
  if (description) out.description = description.slice(0, 160);
  return out;
}

/** A voice of `/v1/voices`: premade, the account's own, or a Library voice added to it. */
const categoryOf = (v: ApiVoice): TtsVoiceCategory => (v.category === "premade" ? "premade" : v.is_owner === false ? "library" : "own");

export interface TtsOptions {
  settings: UserSettings;
  fetch: ElevenFetch;
  /** The open project's folder (its `.chris-cache/tts` keeps the generated speech). */
  projectDir: () => string;
}

export class Tts {
  /** Sample URLs of the voices listed last (id → url): the sample route only fetches these. */
  private samples = new Map<string, string>();
  /** The last list of voices by language, kept a few minutes (a narration asks for it at every line). */
  private listed = new Map<string, { at: number; list: TtsVoiceList }>();

  constructor(private readonly o: TtsOptions) {}

  private get sampleDir(): string {
    return path.join(path.dirname(this.o.settings.file), "tts-samples");
  }
  cacheDir(): string {
    return path.join(this.o.projectDir(), ".chris-cache", "tts");
  }

  get hasKey(): boolean {
    return this.o.settings.elevenLabsKeys.length > 0;
  }
  /** How many keys are set up (with several, a voice one plan cannot use may work with the next). */
  get keyCount(): number {
    return this.o.settings.elevenLabsKeys.length;
  }

  /** The voices, from the last few minutes' list when there is one (`fresh` asks ElevenLabs again: the credits change). */
  async voices(lang: string, fresh = true): Promise<TtsVoiceList> {
    if (!this.hasKey) return { hasKey: false, account: null, voices: [] };
    const kept = this.listed.get(lang);
    if (!fresh && kept && Date.now() - kept.at < 5 * 60_000) return kept.list;
    const list = await this.fetchVoices(lang);
    this.listed.set(lang, { at: Date.now(), list });
    return list;
  }

  /**
   * The voice a tool call names, by id or by name (any case); with none, the
   * first the account can use. Null: no such voice, or none usable.
   */
  async voice(lang: string, wanted?: string): Promise<TtsVoice | null> {
    const { voices } = await this.voices(lang, false);
    const w = wanted?.trim();
    if (!w) return voices.find((v) => v.usable) ?? null;
    const low = w.toLowerCase();
    return voices.find((v) => v.id === w) ?? voices.find((v) => v.name.toLowerCase() === low) ?? voices.find((v) => v.name.toLowerCase().startsWith(low)) ?? null;
  }

  private async fetchVoices(lang: string): Promise<TtsVoiceList> {
    return withKeyFailover(this.o.settings, async (k) => {
      const headers = { "xi-api-key": k.key, accept: "application/json" };
      let account: TtsAccount | null = null;
      const sub = await this.o.fetch(`${ELEVENLABS_API}/v1/user/subscription`, { headers });
      if (sub.ok) {
        const s = (await sub.json()) as { tier?: string; character_count?: number; character_limit?: number };
        account = { tier: s.tier ?? null, used: s.character_count ?? null, limit: s.character_limit ?? null };
      } else if (sub.status !== 401 && sub.status !== 403) throw await errorFrom(sub);
      const free = isFreeTier(account?.tier);
      const res = await this.o.fetch(`${ELEVENLABS_API}/v1/voices`, { headers });
      if (!res.ok) throw await errorFrom(res, "tts");
      const mine = ((await res.json()) as { voices?: ApiVoice[] }).voices ?? [];
      const out: TtsVoice[] = [];
      for (const v of mine) {
        out.push(voiceFrom(v, categoryOf(v), free));
        if (v.preview_url) this.samples.set(v.voice_id, v.preview_url);
      }
      // A few shared voices in the interface's language (the Library): usable on paid plans.
      const lib = await this.o.fetch(`${ELEVENLABS_API}/v1/shared-voices?page_size=24&language=${encodeURIComponent(lang)}&sort=trending`, { headers });
      if (lib.ok) {
        const shared = ((await lib.json()) as { voices?: ApiVoice[] }).voices ?? [];
        for (const v of shared) {
          if (out.some((x) => x.id === v.voice_id)) continue;
          out.push(voiceFrom(v, "library", free));
          if (v.preview_url) this.samples.set(v.voice_id, v.preview_url);
        }
      }
      return { hasKey: true, account, voices: out };
    }, undefined, "tts");
  }

  /** The voice's sample (mp3), downloaded once. Null for a voice not listed or without one. */
  async sample(voiceId: string): Promise<string | null> {
    if (!ID.test(voiceId)) return null;
    const file = path.join(this.sampleDir, `${voiceId}.mp3`);
    if (existsSync(file)) return file;
    const url = this.samples.get(voiceId);
    if (!url) return null;
    const res = await this.o.fetch(url);
    if (!res.ok) return null;
    await mkdir(this.sampleDir, { recursive: true });
    const tmp = `${file}.${process.pid}.part`;
    await writeFile(tmp, new Uint8Array(await res.arrayBuffer()));
    await rename(tmp, file);
    return file;
  }

  /** Says `text` with the voice: the audio and its word timings, from the cache when the same request was made. */
  async speak(req: { voiceId: string; text: string; model: TtsModel; speed: number; variation: keyof typeof VARIATION_STABILITY }, signal?: AbortSignal): Promise<TtsResult> {
    const modelId = TTS_MODELS[req.model];
    const speed = Math.min(1.2, Math.max(0.7, req.speed));
    const body = {
      text: req.text,
      model_id: modelId,
      voice_settings: { stability: VARIATION_STABILITY[req.variation], similarity_boost: 0.75, speed },
    };
    const id = createHash("sha256").update(JSON.stringify([req.voiceId, body])).digest("hex").slice(0, 24);
    const dir = this.cacheDir();
    const meta = path.join(dir, `${id}.json`);
    if (existsSync(meta) && existsSync(path.join(dir, `${id}.mp3`))) {
      const cached = JSON.parse(await readFile(meta, "utf8")) as TtsResult;
      return { ...cached, credits: 0 };
    }
    const out = await withKeyFailover(
      this.o.settings,
      async (k) => {
        const res = await this.o.fetch(`${ELEVENLABS_API}/v1/text-to-speech/${encodeURIComponent(req.voiceId)}/with-timestamps?output_format=mp3_44100_128`, {
          method: "POST",
          headers: { "xi-api-key": k.key, "content-type": "application/json", accept: "application/json" },
          body: JSON.stringify(body),
          signal,
        });
        if (!res.ok) throw await errorFrom(res, "tts");
        return (await res.json()) as { audio_base64?: string; alignment?: Alignment | null; normalized_alignment?: Alignment | null };
      },
      signal,
      "tts",
    );
    if (!out.audio_base64) throw new ElevenLabsError(t("tts.noAudio"), 502, false);
    const words = wordsFrom(out.alignment ?? out.normalized_alignment ?? null);
    const seconds = words.at(-1)?.end ?? lastTime(out.alignment ?? null);
    const result: TtsResult = { id, seconds: Math.round(seconds * 1000) / 1000, words, credits: Math.ceil(req.text.length * (req.model === "fast" ? 0.5 : 1)) };
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, `${id}.mp3`), Buffer.from(out.audio_base64, "base64"));
    await writeFile(meta, JSON.stringify(result));
    return result;
  }

  /** The cached speech's files (audio, timings) by id, or null. */
  cached(id: string): { audio: string; meta: string } | null {
    if (!HASH.test(id)) return null;
    const audio = path.join(this.cacheDir(), `${id}.mp3`);
    const meta = path.join(this.cacheDir(), `${id}.json`);
    return existsSync(audio) && existsSync(meta) ? { audio, meta } : null;
  }
}

type Alignment = { characters?: string[]; character_start_times_seconds?: number[]; character_end_times_seconds?: number[] };

const lastTime = (a: Alignment | null): number => a?.character_end_times_seconds?.at(-1) ?? 0;

/** Characters with times → words with times (tone tags such as `[excited]` are not words). */
export function wordsFrom(a: Alignment | null): TtsWord[] {
  const chars = a?.characters ?? [];
  const st = a?.character_start_times_seconds ?? [];
  const en = a?.character_end_times_seconds ?? [];
  const out: TtsWord[] = [];
  let cur: TtsWord | null = null;
  let inTag = false;
  chars.forEach((c, i) => {
    if (c === "[") inTag = true;
    if (inTag) {
      if (c === "]") inTag = false;
      return;
    }
    if (/\s/.test(c)) {
      if (cur) out.push(cur);
      cur = null;
      return;
    }
    if (!cur) cur = { text: c, start: st[i] ?? 0, end: en[i] ?? st[i] ?? 0 };
    else {
      cur.text += c;
      cur.end = en[i] ?? cur.end;
    }
  });
  if (cur) out.push(cur);
  return out.map((w) => ({ text: w.text, start: Math.round(w.start * 1000) / 1000, end: Math.round(w.end * 1000) / 1000 }));
}

const sendError = (res: Response, e: unknown) => {
  const status = e instanceof ElevenLabsError ? (e.status >= 400 && e.status < 600 ? e.status : 502) : 502;
  res.status(status).json({ error: (e as Error).message });
};

export function registerTtsRoutes(app: Express, tts: Tts): void {
  app.get("/api/tts/sample/:voiceId", async (req: Request, res: Response) => {
    try {
      const file = await tts.sample(String(req.params.voiceId));
      if (!file) return void res.status(404).json({ error: t("tts.noSample") });
      res.sendFile(file, { dotfiles: "allow", headers: { "Cache-Control": "max-age=86400" } });
    } catch (e) {
      sendError(res, e);
    }
  });
  app.get("/tts/:file", (req, res) => {
    const m = /^([a-f0-9]{24})\.mp3$/.exec(String(req.params.file));
    const c = m && tts.cached(m[1]);
    if (!c) return void res.status(404).end();
    res.sendFile(c.audio, { dotfiles: "allow", headers: { "Cache-Control": "no-cache" } });
  });
}
