/**
 * Sounds made to order (ElevenLabs): sound effects and music from a
 * description, with the keys the person set up for transcription (Settings ›
 * Transcription) and the same failover.
 *
 *   GET  /api/sounds            { hasKey }
 *   POST /api/sounds/effect     { text, seconds?, take? }                  → the sound (a file of the resources' sound effects folder)
 *   POST /api/sounds/music      { prompt, seconds?, instrumental?, take? } → the sound (a file of the resources' music folder)
 *
 * What is asked of ElevenLabs (paths, fields, limits) and what it costs is in
 * src/core/sounds.ts, the one place to correct it.
 *
 * A sound is paid once. Each request has an id (a hash of its kind, its body
 * and its `take`; "Another" in the interface asks for the next take): the
 * audio is kept in the project's `.chris-cache/sounds/<id>.mp3` and copied
 * into the resources folder, where the id stays with the file. The same
 * request answers from the resources folder (any project), then from the
 * cache, and only then from ElevenLabs.
 *
 * The assistant has the same through `Sounds.extension()`: `estimate_sounds`
 * (free), `generate_sound_effect` and `generate_music` (credits), and the free
 * catalog's `search_sound_effects` / `use_sound_effect`.
 */
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Express, Request, Response } from "express";
import { z } from "zod";
import { CACHE_DIR } from "../core/proxy.js";
import { EFFECT_VOLUME } from "../core/place-recurso.js";
import {
  EFFECT_API,
  effectCredits,
  effectRequest,
  effectSeconds,
  MUSIC_API,
  musicCredits,
  musicRequest,
  musicSeconds,
  requestCredits,
  soundFileBase,
  type EffectAsk,
  type MadeSound,
  type MusicAsk,
  type SoundKind,
  type SoundRequest,
} from "../core/sounds.js";
import { t } from "../i18n/index.js";
import { errorResult, textResult, type ChatExtension } from "./chat-extensions.js";
import { ELEVENLABS_API, ElevenLabsError, errorFrom, noKeysMessage, withKeyFailover, type ElevenFetch } from "./elevenlabs.js";
import type { Recursos } from "./recursos.js";
import type { UserSettings } from "./settings.js";
import type { CatalogResult, RecursoCategory } from "./types.js";

/** The cache folder inside `.chris-cache` (a line of CACHE_KINDS, costly: it was paid for). */
export const SOUNDS_DIR = "sounds";

export type { MadeSound } from "../core/sounds.js";

export interface SoundsOptions {
  settings: UserSettings;
  fetch: ElevenFetch;
  /** The open project's folder (its `.chris-cache/sounds` keeps what was made). */
  projectDir: () => string;
  recursos: () => Recursos;
  /** A file was added to the resources folder. */
  changed(): void;
}

/** What the assistant's tools need of the editor. */
export interface SoundsHost {
  /** The playhead as last saved by the editor. */
  playhead(): number;
  /** The edit's duration. */
  duration(): number;
  /** Puts a resources file in the edit with its category's defaults, in one project change (one Ctrl+Z). */
  place(o: { path: string; category: "efeitos" | "musicas"; start?: number; track?: string; volume?: number; name?: string }): Promise<{ asset: string; clip: string; track: string; start: number; end: number }>;
  /** Tracks of the project (to refuse a wrong id before paying). */
  tracks(): string[];
  /** The free catalog of sound effects. */
  searchEffects(q: { q?: string; commercial?: boolean; page?: number }): Promise<CatalogResult>;
  /** Downloads a catalog effect into the resources folder; returns its path there. */
  downloadEffect(id: string): Promise<string>;
}

const CATEGORY: Record<SoundKind, RecursoCategory> = { effect: "efeitos", music: "musicas" };
const takeOf = (v: unknown): number => (typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= 99 ? v : 1);

/** The id of a request: its kind, what is sent and which take. */
export function soundId(r: SoundRequest, take = 1): string {
  return createHash("sha256").update(JSON.stringify([r.kind, r.path, r.body, take])).digest("hex").slice(0, 24);
}

export class Sounds {
  /** Requests on their way to ElevenLabs, by id: a second click waits for the first. */
  private making = new Map<string, Promise<MadeSound>>();

  constructor(private readonly o: SoundsOptions) {}

  get hasKey(): boolean {
    return this.o.settings.elevenLabsKeys.length > 0;
  }
  cacheDir(): string {
    return path.join(this.o.projectDir(), CACHE_DIR, SOUNDS_DIR);
  }
  private cacheFile(id: string): string {
    return path.join(this.cacheDir(), `${id}.mp3`);
  }

  /** Where a request's sound already is (the resources folder, else the cache), or null: it would be paid. */
  async known(r: SoundRequest, take = 1): Promise<{ id: string; path?: string } | null> {
    const id = soundId(r, take);
    const kept = (await this.o.recursos().downloaded()).get(`eleven:${id}`);
    if (kept) return { id, path: kept };
    return existsSync(this.cacheFile(id)) ? { id } : null;
  }

  effect(a: EffectAsk & { take?: number; name?: string }, signal?: AbortSignal): Promise<MadeSound> {
    return this.make(effectRequest(a), takeOf(a.take), a.name, signal);
  }
  music(a: MusicAsk & { take?: number; name?: string }, signal?: AbortSignal): Promise<MadeSound> {
    return this.make(musicRequest(a), takeOf(a.take), a.name, signal);
  }

  private make(r: SoundRequest, take: number, name: string | undefined, signal?: AbortSignal): Promise<MadeSound> {
    const id = soundId(r, take);
    const running = this.making.get(id);
    if (running) return running;
    const p = this.produce(r, id, take, name, signal).finally(() => this.making.delete(id));
    this.making.set(id, p);
    return p;
  }

  private async produce(r: SoundRequest, id: string, take: number, name: string | undefined, signal?: AbortSignal): Promise<MadeSound> {
    const text = String(r.kind === "music" ? r.body.prompt : r.body.text);
    if (!text) throw new ElevenLabsError(t("sounds.empty"), 400, false);
    const made = (rel: string, cached: boolean): MadeSound => ({ id, kind: r.kind, path: rel, text, take, ...(r.seconds !== undefined ? { seconds: r.seconds } : {}), credits: cached ? 0 : requestCredits(r), cached });
    const recursos = this.o.recursos();
    const kept = (await recursos.downloaded()).get(`eleven:${id}`);
    if (kept) return made(kept, true);
    const file = this.cacheFile(id);
    let cached = existsSync(file);
    if (!cached) {
      const audio = await withKeyFailover(
        this.o.settings,
        async (k) => {
          const res = await this.o.fetch(`${ELEVENLABS_API}${r.path}?${r.query}`, {
            method: "POST",
            headers: { "xi-api-key": k.key, "content-type": "application/json", accept: "audio/mpeg" },
            body: JSON.stringify(r.body),
            signal,
          });
          if (!res.ok) throw await errorFrom(res, "sound");
          return new Uint8Array(await res.arrayBuffer());
        },
        signal,
        "sound",
      );
      if (!audio.length) throw new ElevenLabsError(t("tts.noAudio"), 502, false);
      await mkdir(this.cacheDir(), { recursive: true });
      const tmp = `${file}.${process.pid}.part`;
      await writeFile(tmp, audio);
      await rename(tmp, file);
    }
    const base = soundFileBase(name ?? text) || (r.kind === "music" ? "music" : "sound");
    const rel = await recursos.keep(CATEGORY[r.kind], `${base}${take > 1 ? ` ${take}` : ""}.mp3`, file, { license: "ElevenLabs", source: "https://elevenlabs.io", catalogId: `eleven:${id}` });
    this.o.changed();
    return made(rel, cached);
  }

  /** The assistant's tools (see the module comment). */
  extension(h: SoundsHost): ChatExtension {
    const NO_KEY =
      "No ElevenLabs key is set up, and making a sound needs one: nothing was generated. Tell the person to add a key in Settings → Transcription (the same keys transcription uses), or use the free catalogs instead (search_sound_effects, search_music).";
    const r3 = (n: number) => Math.round(n * 1000) / 1000;
    const short = (s: unknown, n = 50) => {
      const v = String(s ?? "").replace(/\s+/g, " ").trim();
      return v.length > n ? `${v.slice(0, n - 1)}…` : v;
    };
    const failure = (what: string, e: unknown) => errorResult(`${what} was not generated: ${(e as Error).message}`);
    return {
      tools: {
        estimate_sounds: {
          description:
            `Estimates sound effects and music made to order (ElevenLabs) before paying: about how many credits each one costs, and which were already made (those cost nothing again). Spends no credits. effects: [{ text, seconds? }] (no seconds: ElevenLabs chooses the length, a fixed price); music: [{ prompt?, seconds? }] (seconds default: the edit's length, between ${MUSIC_API.minSeconds} and ${MUSIC_API.maxSeconds}). The figures are estimates: say "about". Call it before generate_sound_effect / generate_music and show the person the list with its total.`,
          shape: {
            effects: z.array(z.object({ text: z.string().min(1), seconds: z.number().positive().optional(), take: z.number().int().min(1).max(99).optional() })).max(40).optional(),
            music: z.array(z.object({ prompt: z.string().optional(), seconds: z.number().positive().optional(), instrumental: z.boolean().optional(), take: z.number().int().min(1).max(99).optional() })).max(10).optional(),
          },
          run: async (i) => {
            const o = i as { effects?: (EffectAsk & { take?: number })[]; music?: (Partial<MusicAsk> & { take?: number })[] };
            const effects = [];
            for (const e of o.effects ?? []) {
              const known = await this.known(effectRequest(e), takeOf(e.take));
              effects.push({ text: short(e.text, 80), seconds: effectSeconds(e.seconds) ?? "automatic", credits: known ? 0 : effectCredits(e.seconds), ...(known ? { alreadyMade: true } : {}) });
            }
            const music = [];
            for (const m of o.music ?? []) {
              const seconds = musicSeconds(m.seconds ?? h.duration());
              const known = m.prompt ? await this.known(musicRequest({ prompt: m.prompt, seconds, instrumental: m.instrumental }), takeOf(m.take)) : null;
              music.push({ ...(m.prompt ? { prompt: short(m.prompt, 80) } : {}), seconds, credits: known ? 0 : musicCredits(seconds), ...(known ? { alreadyMade: true } : {}) });
            }
            return textResult({
              effects,
              music,
              total: [...effects, ...music].reduce((n, x) => n + x.credits, 0),
              hasKey: this.hasKey,
              note: "Estimates in ElevenLabs credits (about). The free ElevenLabs plan may not include music, nor commercial use of what is generated: say so when it matters." + (this.hasKey ? "" : " No ElevenLabs key is set up: the person adds one in Settings → Transcription."),
            });
          },
        },
        generate_sound_effect: {
          description:
            `Makes a sound effect from a description (ElevenLabs sound generation) and puts it in the edit: a file in the resources' sound effects folder, an asset, and an audio clip on an "Effects" track (made when missing; a second one when two effects overlap) at ${Math.round(EFFECT_VOLUME * 100)} % volume. SPENDS the person's ElevenLabs credits (see estimate_sounds; the same request is never paid twice). ASK FIRST: propose the list of effects with the time of each and the estimated total, and generate only what the person agreed to. Free alternatives first when they fit: search_sound_effects. text: what is heard, in English, concrete ("fast cinematic whoosh", "soft bubbly pop", "camera shutter click"); one sound per call. seconds: ${EFFECT_API.minSeconds}–${EFFECT_API.maxSeconds} (default: ElevenLabs chooses). take: 2, 3… for another version of the same description (each new take is paid). place: { start (timeline seconds; default: the playhead), track (a track id) }, or false to only keep the file in the resources. volume: 0–2 (default ${EFFECT_VOLUME}). name: the file's and the clip's name. One Ctrl+Z removes the clip and the asset.`,
          shape: {
            text: z.string().min(1).max(EFFECT_API.maxChars),
            seconds: z.number().min(EFFECT_API.minSeconds).max(EFFECT_API.maxSeconds).optional(),
            influence: z.number().min(0).max(1).optional(),
            take: z.number().int().min(1).max(99).optional(),
            place: z.union([z.literal(false), z.object({ start: z.number().min(0).optional(), track: z.string().min(1).optional() })]).optional(),
            volume: z.number().min(0).max(2).optional(),
            name: z.string().min(1).max(80).optional(),
          },
          run: async (i) => {
            const o = i as unknown as EffectAsk & { take?: number; place?: false | { start?: number; track?: string }; volume?: number; name?: string };
            const place = o.place === false ? null : (o.place ?? {});
            if (place?.track && !h.tracks().includes(place.track)) return errorResult(`There is no track "${place.track}". Tracks: ${h.tracks().join(", ") || "(none)"}. Nothing was generated.`);
            if (!this.hasKey && !(await this.known(effectRequest(o), takeOf(o.take)))) return errorResult(NO_KEY);
            let made: MadeSound;
            try {
              made = await this.effect(o);
            } catch (e) {
              return failure("The sound effect", e);
            }
            const where = place ? await h.place({ path: made.path, category: "efeitos", start: place.start ?? h.playhead(), track: place.track, volume: o.volume, name: o.name }) : null;
            return textResult({
              file: made.path,
              ...(where ? { asset: where.asset, clip: where.clip, track: where.track, start: r3(where.start), end: r3(where.end), seconds: r3(where.end - where.start) } : {}),
              take: made.take,
              credits: made.credits,
              ...(made.cached ? { cached: true } : {}),
              note: (made.cached ? "Already made: no credits spent. " : "The credits are an estimate. ") + (where ? "On the timeline: move or trim the clip like any other; another version is take + 1." : "Kept in the resources, not on the timeline: use_recurso places it."),
            });
          },
        },
        generate_music: {
          description:
            `Makes a piece of music from a description (ElevenLabs Music) and puts it under the edit like catalog music: a file in the resources' music folder, an asset, and a clip on the "Music" track from the start to the end of the video at 30 % with ducking and a 2 s fade out. SPENDS the person's ElevenLabs credits, more than anything else here (see estimate_sounds; the same request is never paid twice), and the free ElevenLabs plan may not include music nor commercial use. ASK FIRST: say the style you would ask for, the length and the estimated cost, offer the free catalog (search_music) as the alternative, and generate only after the person agreed. prompt: style, mood, instruments, tempo, in English ("warm lo-fi hip hop, mellow keys, 80 bpm"); never the name of an artist or a song. seconds: ${MUSIC_API.minSeconds}–${MUSIC_API.maxSeconds} (default: the edit's length). instrumental: default true (no singing, right under a voice). take: 2, 3… for another version (each paid). place: false to only keep the file. name: the file's and the clip's name. One Ctrl+Z removes the clip and the asset.`,
          shape: {
            prompt: z.string().min(1).max(MUSIC_API.maxChars),
            seconds: z.number().min(MUSIC_API.minSeconds).max(MUSIC_API.maxSeconds).optional(),
            instrumental: z.boolean().optional(),
            take: z.number().int().min(1).max(99).optional(),
            place: z.boolean().optional(),
            name: z.string().min(1).max(80).optional(),
          },
          run: async (i) => {
            const o = i as unknown as MusicAsk & { take?: number; place?: boolean; name?: string };
            const ask = { ...o, seconds: musicSeconds(o.seconds ?? h.duration()) };
            if (!this.hasKey && !(await this.known(musicRequest(ask), takeOf(o.take)))) return errorResult(NO_KEY);
            let made: MadeSound;
            try {
              made = await this.music(ask);
            } catch (e) {
              return failure("The music", e);
            }
            const where = o.place === false ? null : await h.place({ path: made.path, category: "musicas", name: o.name });
            return textResult({
              file: made.path,
              ...(where ? { asset: where.asset, clip: where.clip, track: where.track, start: r3(where.start), end: r3(where.end) } : {}),
              seconds: ask.seconds,
              instrumental: o.instrumental !== false,
              take: made.take,
              credits: made.credits,
              ...(made.cached ? { cached: true } : {}),
              note: (made.cached ? "Already made: no credits spent. " : "The credits are an estimate. ") + (where ? "Under the edit at 30 % with ducking; another version is take + 1." : "Kept in the resources, not on the timeline: use_recurso places it."),
            });
          },
        },
        search_sound_effects: {
          description:
            "Searches free sound effects (Openverse: Creative Commons sounds, mostly from Freesound). Costs nothing. q in English works best (\"whoosh\", \"camera shutter\", \"crowd applause\"). commercial=true leaves out NC licenses. Each result has its license: with CC BY, remind the person of the credit. Place one with use_sound_effect.",
          shape: { q: z.string().optional(), commercial: z.boolean().optional(), page: z.number().int().min(1).optional() },
          run: async (i) => {
            const r = await h.searchEffects(i as { q?: string; commercial?: boolean; page?: number });
            return textResult({
              total: r.total,
              page: r.page,
              pages: r.pages,
              effects: r.tracks.map((x) => ({ id: x.id, title: x.title, by: x.artist, seconds: Math.round(x.duration * 10) / 10, tags: x.moods.slice(0, 6), license: x.license, commercial: x.commercial, downloaded: !!x.downloaded })),
            });
          },
        },
        use_sound_effect: {
          description: `Downloads a free sound effect (id from search_sound_effects) into the resources' sound effects folder, if not there yet, and puts it on the "Effects" track at start (timeline seconds; default: the playhead) at ${Math.round(EFFECT_VOLUME * 100)} % volume (volume: 0–2). The license credit stays in the asset (credit field). One Ctrl+Z removes it.`,
          shape: { id: z.string().min(1), start: z.number().min(0).optional(), volume: z.number().min(0).max(2).optional() },
          run: async (i) => {
            const o = i as { id: string; start?: number; volume?: number };
            const rel = await h.downloadEffect(o.id);
            const where = await h.place({ path: rel, category: "efeitos", start: o.start ?? h.playhead(), volume: o.volume });
            return textResult({ file: rel, asset: where.asset, clip: where.clip, track: where.track, start: r3(where.start), end: r3(where.end) });
          },
        },
      },
      label: (name, i) => {
        if (name === "estimate_sounds") return t("sounds.toolEstimate");
        if (name === "generate_sound_effect") return t("sounds.toolEffect", { short: short(i.text) });
        if (name === "generate_music") return t("sounds.toolMusic", { short: short(i.prompt) });
        if (name === "search_sound_effects") return t("sounds.toolSearch", { q: i.q ? `: “${short(i.q, 40)}”` : "" });
        if (name === "use_sound_effect") return t("sounds.toolUse");
        return undefined;
      },
    };
  }
}

const sendError = (res: Response, e: unknown) => {
  const status = e instanceof ElevenLabsError && e.status >= 400 && e.status < 600 ? e.status : 502;
  res.status(status).json({ error: (e as Error).message });
};

export function registerSoundsRoutes(app: Express, sounds: Sounds): void {
  app.get("/api/sounds", (_req: Request, res: Response) => {
    res.json({ hasKey: sounds.hasKey });
  });
  const route = (kind: SoundKind) => async (req: Request, res: Response) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    const text = typeof b.text === "string" ? b.text : typeof b.prompt === "string" ? b.prompt : "";
    if (!text.trim()) return void res.status(400).json({ error: t("sounds.empty") });
    const seconds = typeof b.seconds === "number" && Number.isFinite(b.seconds) && b.seconds > 0 ? b.seconds : undefined;
    const take = takeOf(b.take);
    try {
      // Without a key the sound may still be one already made.
      if (!sounds.hasKey) {
        const r = kind === "music" ? musicRequest({ prompt: text, seconds, instrumental: b.instrumental !== false }) : effectRequest({ text, seconds });
        if (!(await sounds.known(r, take))) return void res.status(400).json({ error: noKeysMessage(), code: "no-key" });
      }
      // Never stopped when the page goes away: what ElevenLabs makes is paid for, so it is always kept.
      res.json(kind === "music" ? await sounds.music({ prompt: text, seconds, instrumental: b.instrumental !== false, take }) : await sounds.effect({ text, seconds, take }));
    } catch (e) {
      if (!res.headersSent) sendError(res, e);
    }
  };
  app.post("/api/sounds/effect", route("effect"));
  app.post("/api/sounds/music", route("music"));
}
