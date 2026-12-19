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
 * plan. The plan is read from every key (`account.plan`): "paid" when one of
 * them is on a paid plan, "free" when all are on Free, "unknown" when a key
 * cannot read its subscription (it lacks the User › Read permission). So the
 * assistant only offers what the account can say:
 *
 *  - Free: the Library voices are left out of the list (`paidOnly` counts
 *    them) and `narrate` refuses one by name before spending anything;
 *  - unknown: they are listed with `usable: false` (not verified) and tried
 *    only when the person picks one;
 *  - paid: all of them, the Library's narrators in the language first.
 *
 * `recommended` names the best voices for the language and the plan (the
 * default of `narrate` is the first).
 */
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Express, Request, Response } from "express";
import { getLocale, t } from "../i18n/index.js";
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
/** What the account's keys allow: "paid" when one key is on a paid plan, "free" when all are on Free, else "unknown". */
export type TtsPlan = "free" | "paid" | "unknown";
export interface TtsAccount {
  /** `"free"`, `"starter"`, `"creator"`… of the key that listed the voices; null when it cannot read it. */
  tier: string | null;
  used: number | null;
  limit: number | null;
  plan: TtsPlan;
}
export interface TtsVoiceList {
  /** False when no ElevenLabs key is set up. */
  hasKey: boolean;
  account: TtsAccount | null;
  voices: TtsVoice[];
  /** The best voices for the language and the plan, best first (ids of `voices`, all usable). */
  recommended?: string[];
  /** On Free: how many Library voices were left out (they need a paid plan). */
  paidOnly?: number;
  /** What the assistant must know about the plan, in a sentence. */
  note?: string;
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

/** The plan of several keys' tiers (null: that key could not read it). */
export function planOf(tiers: (string | null)[]): TtsPlan {
  if (tiers.some((t) => !!t && !isFreeTier(t))) return "paid";
  if (tiers.length && tiers.every((t) => isFreeTier(t))) return "free";
  return "unknown";
}

/**
 * The best voices for a narration in `lang` on this plan, best first: the
 * person's own voices, then (paid) the Library's narrators in the language,
 * then voices that speak the language or say they narrate, then the premade
 * ones. Only usable voices.
 */
export function recommendVoices(voices: TtsVoice[], lang: string, plan: TtsPlan, max = 3): string[] {
  const l = lang.toLowerCase().split(/[-_]/)[0]!;
  const score = (v: TtsVoice): number => {
    let n = 0;
    if (v.category === "own") n += 8;
    if (v.category === "library" && plan === "paid") n += 4;
    if (v.language && v.language.toLowerCase().split(/[-_]/)[0] === l) n += 3;
    if (/narrat|storytell|documentar|audiobook|deep|warm/i.test(`${v.name} ${v.description ?? ""}`)) n += 1;
    if (v.hasSample) n += 0.5;
    return n;
  };
  return voices
    .filter((v) => v.usable)
    .map((v, i) => ({ v, i, s: score(v) }))
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .slice(0, max)
    .map((x) => x.v.id);
}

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

function voiceFrom(v: ApiVoice, category: TtsVoiceCategory, plan: TtsPlan): TtsVoice {
  const l = v.labels ?? {};
  const out: TtsVoice = {
    id: v.voice_id,
    name: v.name ?? v.voice_id,
    category,
    // A Library voice is sure only on a paid plan; with the plan unknown it may work, but it is not offered as sure.
    usable: category !== "library" || plan === "paid",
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
  /** The last list of voices by language and keys, kept a few minutes (a narration asks for it at every line). */
  private listed = new Map<string, { at: number; list: TtsVoiceList; hidden: TtsVoice[] }>();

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
    return (await this.listing(lang, fresh)).list;
  }

  private async listing(lang: string, fresh: boolean): Promise<{ list: TtsVoiceList; hidden: TtsVoice[] }> {
    if (!this.hasKey) return { list: { hasKey: false, account: null, voices: [] }, hidden: [] };
    // Another key (added, removed) may change the plan: the list is kept per set of keys.
    const id = `${lang}|${this.o.settings.elevenLabsKeys.map((k) => k.id).join(",")}`;
    const kept = this.listed.get(id);
    if (!fresh && kept && Date.now() - kept.at < 5 * 60_000) return kept;
    const got = await this.fetchVoices(lang);
    this.listed.set(id, { at: Date.now(), ...got });
    return got;
  }

  /** The plan of the keys, from the last list (listing again when there is none). */
  async plan(lang: string): Promise<TtsPlan> {
    return (await this.listing(lang, false)).list.account?.plan ?? "unknown";
  }

  /**
   * The voice a tool call names, by id or by name (any case); with none, the
   * best the account can use (`recommended`). Null: no such voice, or none usable.
   * A Library voice left out of the list on Free is still found by name, so the
   * refusal can say why.
   */
  async voice(lang: string, wanted?: string): Promise<TtsVoice | null> {
    const { list, hidden } = await this.listing(lang, false);
    const voices = list.voices;
    const w = wanted?.trim();
    if (!w) return voices.find((v) => v.id === list.recommended?.[0]) ?? voices.find((v) => v.usable) ?? null;
    const low = w.toLowerCase();
    const all = [...voices, ...hidden];
    return all.find((v) => v.id === w) ?? all.find((v) => v.name.toLowerCase() === low) ?? all.find((v) => v.name.toLowerCase().startsWith(low)) ?? null;
  }

  /**
   * Why a voice cannot be used on this plan (before any credit is spent), or null.
   * Only a sure refusal: every key on Free and a Library voice. With the plan
   * unknown the call is tried (a paid plan may say it).
   */
  async refusal(lang: string, v: TtsVoice): Promise<string | null> {
    if (v.usable || (await this.plan(lang)) !== "free") return null;
    return `"${v.name}" is a Voice Library voice and the person's ElevenLabs plan is Free, which cannot use Library voices through the API: offer one of list_voices (the recommended ones first), or tell the person it needs a paid plan.`;
  }

  /** Each key's tier (null: the key cannot read it), read at the same time, never failing. */
  private async tiers(): Promise<Map<string, { tier: string | null; used: number | null; limit: number | null }>> {
    const out = new Map<string, { tier: string | null; used: number | null; limit: number | null }>();
    await Promise.all(
      this.o.settings.elevenLabsKeys.map(async (k) => {
        try {
          const sub = await this.o.fetch(`${ELEVENLABS_API}/v1/user/subscription`, { headers: { "xi-api-key": k.key, accept: "application/json" } });
          if (!sub.ok) return void out.set(k.id, { tier: null, used: null, limit: null });
          const s = (await sub.json()) as { tier?: string; character_count?: number; character_limit?: number };
          out.set(k.id, { tier: s.tier ?? null, used: s.character_count ?? null, limit: s.character_limit ?? null });
        } catch {
          out.set(k.id, { tier: null, used: null, limit: null });
        }
      }),
    );
    return out;
  }

  private async fetchVoices(lang: string): Promise<{ list: TtsVoiceList; hidden: TtsVoice[] }> {
    const tiers = await this.tiers();
    const plan = planOf(this.o.settings.elevenLabsKeys.map((k) => tiers.get(k.id)?.tier ?? null));
    return withKeyFailover(this.o.settings, async (k) => {
      const headers = { "xi-api-key": k.key, accept: "application/json" };
      const mineTier = tiers.get(k.id) ?? { tier: null, used: null, limit: null };
      const account: TtsAccount = { ...mineTier, plan };
      const res = await this.o.fetch(`${ELEVENLABS_API}/v1/voices`, { headers });
      if (!res.ok) throw await errorFrom(res, "tts");
      const mine = ((await res.json()) as { voices?: ApiVoice[] }).voices ?? [];
      const all: TtsVoice[] = [];
      for (const v of mine) {
        all.push(voiceFrom(v, categoryOf(v), plan));
        if (v.preview_url) this.samples.set(v.voice_id, v.preview_url);
      }
      // Shared voices in the interface's language (the Library): the best narrators of a paid plan.
      const lib = await this.o.fetch(`${ELEVENLABS_API}/v1/shared-voices?page_size=24&language=${encodeURIComponent(lang)}&sort=trending`, { headers });
      if (lib.ok) {
        const shared = ((await lib.json()) as { voices?: ApiVoice[] }).voices ?? [];
        for (const v of shared) {
          if (all.some((x) => x.id === v.voice_id)) continue;
          all.push(voiceFrom(v, "library", plan));
          if (v.preview_url) this.samples.set(v.voice_id, v.preview_url);
        }
      }
      // On Free the Library voices are not offered at all: the assistant sees only what the account can say.
      const voices = plan === "free" ? all.filter((v) => v.category !== "library") : all;
      const hidden = plan === "free" ? all.filter((v) => v.category === "library") : [];
      const list: TtsVoiceList = { hasKey: true, account, voices, recommended: recommendVoices(voices, lang, plan) };
      if (hidden.length) list.paidOnly = hidden.length;
      list.note =
        plan === "free"
          ? "Free plan: only these voices (the account's own and the premade ones) can speak through the API. Offer only them, the recommended first; Library voices need a paid plan."
          : plan === "paid"
            ? "Paid plan: every voice here is usable, Library narrators included. Offer the best for the subject, the recommended first."
            : "The plan could not be read (a key without the User › Read permission): only voices with usable=true are sure; offer those. A Library voice (usable=false) works only if the plan is paid: use it only when the person picks it.";
      return { list, hidden };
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
  // The voices for the narration step (docs/AI-JOURNEY.md 5.3): `fresh=1` asks ElevenLabs again.
  app.get("/api/tts/voices", async (req: Request, res: Response) => {
    try {
      res.json(await tts.voices(getLocale(), req.query.fresh === "1" || req.query.fresh === "true"));
    } catch (e) {
      sendError(res, e);
    }
  });
  // How long a text is said and what it costs: spends nothing.
  app.post("/api/tts/estimate", (req: Request, res: Response) => {
    const text = typeof req.body?.text === "string" ? req.body.text.slice(0, 20_000) : "";
    const model: TtsModel = req.body?.model === "fast" ? "fast" : "expressive";
    const speed = typeof req.body?.speed === "number" && req.body.speed >= 0.7 && req.body.speed <= 1.2 ? req.body.speed : 1;
    res.json({ seconds: Math.round(speechSeconds(text, speed) * 10) / 10, credits: ttsCredits(text, model) });
  });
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
