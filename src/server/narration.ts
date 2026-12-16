/**
 * Narration for the assistant: text spoken by a synthetic voice (ElevenLabs,
 * tts.ts) becomes an audio file of the project, a clip on the timeline and a
 * transcript, so captions, the script (Text mode) and `get_script` treat it
 * exactly like a transcribed recording.
 *
 *   list_voices          the voices the account's plan can use, the project's narrator, the credits left
 *   estimate_narration   seconds and credits of a text, before paying
 *   generate_narration   the only one that spends credits (never twice for the same text and voice:
 *                        tts.ts caches by content)
 *
 * The audio is copied from `.chris-cache/tts` into the project's narration
 * folder (named in the app's language, `folderName("narration")`): the project
 * keeps working when the cache is cleaned. The transcript is the text itself
 * with the word timings ElevenLabs returns, stored where transcription stores
 * its own (transcribe.ts).
 */
import { existsSync } from "node:fs";
import { copyFile, mkdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { speechSeconds, spokenText, toneTag, TTS_MODELS, ttsCredits, type TtsModel } from "../core/anim-brief.js";
import { addClip, lengthOf, nextId, type Sources } from "../core/edit.js";
import { buildScript, captionsFromScript } from "../core/script.js";
import type { Transcript } from "../core/transcript.js";
import { getLocale, t } from "../i18n/index.js";
import type { CastVoice, Project } from "../schema/project.js";
import { errorResult, textResult, type ChatExtension } from "./chat-extensions.js";
import { localizedPath } from "./localized-paths.js";
import { mediaKey } from "./transcribe.js";
import type { Tts, TtsResult } from "./tts.js";

/** Most characters one narration call takes: longer texts go paragraph by paragraph (each one a clip that can be moved). */
export const NARRATION_MAX_CHARS = 3000;

export interface NarrationHost {
  dir(): string;
  project(): Project;
  /** The playhead as last saved by the editor. */
  playhead(): number;
  tts: Pick<Tts, "voices" | "speak" | "cached">;
  /** ElevenLabs keys are set up (Settings › Transcription). */
  hasKey(): boolean;
  /**
   * Registers a file as an asset and lets `edit` place it, in ONE project change through the
   * same path as PUT /api/project (one Ctrl+Z). `sources` already knows the new file. Returns the asset's id.
   */
  addAsset(file: string, edit: (project: Project, assetId: string, sources: Sources) => Project): Promise<string>;
  /** Keeps a transcript for an asset, in the cache transcription uses. */
  storeTranscript(transcript: Transcript): Promise<void>;
}

const NO_KEY =
  "No ElevenLabs key is set up, and narration needs one: nothing was generated. Tell the person to add a key in Settings → Transcription (the same keys transcription uses; the free plan works with the account's own and premade voices).";

/** A file name from the person's words: letters, digits, spaces, `-` and `_` (safe on Windows and the Mac). */
function fileBase(text: string): string {
  return text
    .normalize("NFC")
    .replace(/[^\p{L}\p{N} _-]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 40)
    .trim();
}

/** Where the speech goes in the narration folder: a file with the same audio is reused, another gets a number. */
async function narrationFile(folder: string, base: string, audio: string): Promise<string> {
  const data = await readFile(audio);
  for (let n = 1; ; n++) {
    const file = path.join(folder, `${base}${n > 1 ? ` ${n}` : ""}.mp3`);
    if (!existsSync(file)) {
      await mkdir(folder, { recursive: true });
      await copyFile(audio, file);
      return file;
    }
    if ((await readFile(file)).equals(data)) return file;
  }
}

/** The voice's saved settings when it is the narrator's or a cast member's. */
function savedVoice(p: Project, voiceId: string): CastVoice | undefined {
  return [p.narrator, ...(p.cast ?? []).map((c) => c.voice)].find((v) => v?.voiceId === voiceId);
}

/** Is the file inside the folder? */
const inside = (folder: string, file: string): boolean => path.resolve(file).startsWith(path.resolve(folder) + path.sep);

/**
 * The track a narration goes on: a narration track (named so, or holding only narration files)
 * that is free during the clip, else a new one at the bottom (sound only: out of the way of the picture).
 */
function narrationTrack(p: Project, sources: Sources, o: { dir: string; folder: string; start: number; seconds: number }): { project: Project; trackId: string } {
  const name = t("narration.track");
  const fromFolder = (assetId: string) => {
    const a = p.assets.find((x) => x.id === assetId);
    return !!a && inside(o.folder, path.resolve(o.dir, a.path));
  };
  const isNarration = (trackId: string, trackName?: string) => {
    const clips = p.clips.filter((c) => c.track === trackId);
    return clips.length ? clips.every((c) => fromFolder(c.asset)) : trackName === name;
  };
  const busy = (trackId: string) =>
    p.clips.some((c) => {
      if (c.track !== trackId) return false;
      try {
        return c.start < o.start + o.seconds && c.start + lengthOf(c, sources, p.assets) > o.start;
      } catch {
        return true;
      }
    });
  const mine = p.tracks.filter((tt) => isNarration(tt.id, tt.name));
  const free = mine.find((tt) => !tt.locked && !busy(tt.id));
  if (free) return { project: p, trackId: free.id };
  const next = structuredClone(p);
  const id = nextId("n", next.tracks.map((tt) => tt.id));
  next.tracks.unshift({ id, name: mine.length ? `${name} ${mine.length + 1}` : name, hidden: false, muted: false, locked: false });
  return { project: next, trackId: id };
}

const langOf = (v: unknown): string =>
  typeof v === "string" && /^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,8})?$/.test(v.trim()) ? v.trim().toLowerCase().split("-")[0] : getLocale().split("-")[0].toLowerCase();

const r3 = (n: number) => Math.round(n * 1000) / 1000;

export function narrationExtension(h: NarrationHost): ChatExtension {
  const narratorOf = (p: Project) => (p.narrator ? { voiceId: p.narrator.voiceId, ...(p.narrator.name ? { name: p.narrator.name } : {}), speed: p.narrator.speed, variation: p.narrator.variation, ...(p.narrator.tone ? { tone: p.narrator.tone } : {}) } : null);

  return {
    tools: {
      list_voices: {
        description:
          "Lists the text-to-speech voices this ElevenLabs account can use for narration (id, name, category, gender, age, accent, language, description), the project's narrator if one is set (`narrator` in the project file: the default voice of generate_narration), the cast's voices, and the account's plan and credits left when the key can read them. Spends no credits. language (e.g. \"pt\", \"en\") picks the language of the shared-library voices listed; default: the app's language. To set the narrator, write /narrator with patch_project: { voiceId, name, speed (0.7–1.2), variation: \"creative\" | \"natural\" | \"robust\", tone? }.",
        shape: { language: z.string().min(2).max(8).optional() },
        run: async (i) => {
          const p = h.project();
          const mine = { narrator: narratorOf(p), cast: (p.cast ?? []).filter((c) => c.voice).map((c) => ({ id: c.id, name: c.name, voiceId: c.voice!.voiceId, ...(c.voice!.name ? { voice: c.voice!.name } : {}) })) };
          if (!h.hasKey()) return textResult({ hasKey: false, ...mine, voices: [], note: NO_KEY });
          let list;
          try {
            list = await h.tts.voices(langOf(i.language));
          } catch (e) {
            return errorResult(`The voices could not be listed: ${(e as Error).message}`);
          }
          const a = list.account;
          const usable = list.voices.filter((v) => v.usable);
          const locked = list.voices.length - usable.length;
          return textResult({
            hasKey: true,
            account: a ? { plan: a.tier, creditsUsed: a.used, creditsLimit: a.limit, ...(a.used !== null && a.limit !== null ? { creditsLeft: Math.max(0, a.limit - a.used) } : {}) } : null,
            ...mine,
            voices: usable.map((v) => ({ id: v.id, name: v.name, category: v.category, ...(v.gender ? { gender: v.gender } : {}), ...(v.age ? { age: v.age } : {}), ...(v.accent ? { accent: v.accent } : {}), ...(v.language ? { language: v.language } : {}), ...(v.description ? { description: v.description } : {}) })),
            ...(locked ? { note: `${locked} shared-library voices are not listed: this plan cannot use them through the API (a paid plan can).` } : {}),
          });
        },
      },
      estimate_narration: {
        description:
          "Estimates a narration before paying for it: how many seconds the text takes to say (an average voice; the real one may differ by about 15 %) and the credits it costs (one per character with the expressive model, half with the fast one). Spends no credits. Use it to write a narration that fits a duration, and always before generating a long text.",
        shape: { text: z.string().min(1), speed: z.number().min(0.7).max(1.2).optional(), model: z.enum(["expressive", "fast"]).optional() },
        run: async (i) => {
          const { text, speed, model } = i as { text: string; speed?: number; model?: TtsModel };
          const sp = speed ?? h.project().narrator?.speed ?? 1;
          const said = spokenText(text);
          return textResult({
            seconds: Math.round(speechSeconds(text, sp) * 10) / 10,
            characters: said.length,
            words: said ? said.split(" ").length : 0,
            speed: sp,
            credits: { expressive: ttsCredits(text.trim(), "expressive"), fast: ttsCredits(said, "fast"), ...(model ? { chosen: ttsCredits(model === "fast" ? said : text.trim(), model) } : {}) },
            ...(said.length > NARRATION_MAX_CHARS ? { note: `Longer than one call takes (${NARRATION_MAX_CHARS} characters): generate it paragraph by paragraph.` } : {}),
          });
        },
      },
      generate_narration: {
        description:
          `Says a text with a synthetic voice (ElevenLabs text to speech) and puts it in the edit: an audio file in the project's narration folder, an asset, an audio clip on the timeline and a transcript with the exact time of every word, so captions and the script (get_script) work on it like on a transcribed recording. SPENDS the account's credits (about one per character; the same text with the same voice and settings is never paid twice): call estimate_narration first when the text is long or must fit a duration, and generate the text the person agreed to. voiceId: default the project's narrator; with no narrator and no voiceId it refuses, so call list_voices, choose with the person and pass voiceId (and set /narrator with patch_project to keep it). model: "expressive" (default; reads tone tags written in the text such as [excited], [whispers], [laughs]) or "fast" (half the credits, no tags). speed 0.7–1.2 (default: the voice's). place: { start (timeline seconds; default: the playhead), track (a track id; default: a free narration track, made at the bottom when needed) }, or false to only add the file to the project. captions: true also makes the captions of this clip from its words (in the project's caption style). name: the file's and the clip's name (default: the first words). language: the text's language code (default: the app's), kept with the transcript. At most ${NARRATION_MAX_CHARS} characters a call: narrate longer texts paragraph by paragraph, each placed at the end of the one before (the answer gives \`end\`). One Ctrl+Z removes the clip and the asset.`,
        shape: {
          text: z.string().min(1),
          voiceId: z.string().min(1).max(128).optional(),
          model: z.enum(["expressive", "fast"]).optional(),
          speed: z.number().min(0.7).max(1.2).optional(),
          place: z.union([z.literal(false), z.object({ start: z.number().min(0).optional(), track: z.string().min(1).optional() })]).optional(),
          captions: z.boolean().optional(),
          name: z.string().min(1).max(80).optional(),
          language: z.string().min(2).max(8).optional(),
        },
        run: async (i) => {
          const o = i as { text: string; voiceId?: string; model?: TtsModel; speed?: number; place?: false | { start?: number; track?: string }; captions?: boolean; name?: string; language?: string };
          const p = h.project();
          if (!h.hasKey()) return errorResult(NO_KEY);
          const voiceId = o.voiceId ?? p.narrator?.voiceId;
          if (!voiceId)
            return errorResult(
              "No voice to narrate with: the project has no narrator and no voiceId was given, so nothing was generated. Call list_voices, choose a voice with the person (or pick one that fits and say which), then call again with voiceId; set /narrator with patch_project so the next narrations use it.",
            );
          const model: TtsModel = o.model ?? "expressive";
          const said = spokenText(o.text);
          if (!said) return errorResult("The text has nothing to say (only tone tags or spaces).");
          if (said.length > NARRATION_MAX_CHARS)
            return errorResult(`The text has ${said.length} characters and one call takes ${NARRATION_MAX_CHARS}: narrate it paragraph by paragraph, each call placed at the end of the one before.`);
          const place = o.place === false ? null : (o.place ?? {});
          if (place?.track && !p.tracks.some((tt) => tt.id === place.track)) return errorResult(`There is no track "${place.track}". Tracks: ${p.tracks.map((tt) => tt.id).join(", ") || "(none)"}.`);
          const voice = savedVoice(p, voiceId);
          // The fast model does not read tags; the expressive one gets the voice's own tone when the text names none.
          const text = model === "fast" ? said : /\[[^\]]+\]/.test(o.text) || !voice?.tone ? o.text.trim() : `${toneTag(voice.tone)} ${said}`;
          let r: TtsResult;
          try {
            r = await h.tts.speak({ voiceId, text, model, speed: o.speed ?? voice?.speed ?? 1, variation: voice?.variation ?? "natural" });
          } catch (e) {
            return errorResult(`The narration was not generated: ${(e as Error).message}`);
          }
          const cached = h.tts.cached(r.id);
          if (!cached) return errorResult("The narration was generated but its audio is not in the cache; try again.");
          const folder = localizedPath(h.dir(), "narration");
          const file = await narrationFile(folder, fileBase(o.name ?? said.split(" ").slice(0, 6).join(" ")) || path.basename(folder), cached.audio);
          const st = await stat(file);
          const words = r.words.map((w, id) => ({ id, text: w.text, start: w.start, end: w.end, type: "word" as const }));
          const transcript = (assetId: string, duration: number): Transcript => ({
            assetId,
            language: langOf(o.language),
            duration,
            words,
            model: TTS_MODELS[model],
            engine: "elevenlabs",
            createdAt: new Date().toISOString(),
            contentKey: mediaKey({ path: file, size: st.size, mtimeMs: st.mtimeMs }),
          });
          const placed: { clip?: string; track?: string; start?: number; end?: number; captions?: number; seconds: number } = { seconds: r.seconds };
          const assetId = await h.addAsset(file, (project, id, sources) => {
            const info = sources instanceof Map ? sources.get(id) : sources[id];
            placed.seconds = info?.duration || r.seconds;
            const asset = project.assets.find((a) => a.id === id);
            if (asset && o.name) asset.name = o.name;
            if (!place) return project;
            const start = place.start ?? h.playhead();
            let next = project;
            let trackId = place.track;
            if (!trackId) ({ project: next, trackId } = narrationTrack(next, sources, { dir: h.dir(), folder, start, seconds: placed.seconds }));
            const added = addClip(next, sources, { assetId: id, trackId, start });
            next = added.project;
            const clip = next.clips.find((c) => c.id === added.clipId)!;
            if (o.name) clip.name = o.name;
            Object.assign(placed, { clip: clip.id, track: trackId, start: clip.start, end: r3(clip.start + placed.seconds) });
            if (o.captions) {
              const doc = buildScript(next, sources, new Map([[id, { transcript: transcript(id, placed.seconds), analysis: null }]]));
              next = captionsFromScript(next, sources, doc, [clip.id]);
              placed.captions = next.subtitles.items.filter((s) => s.clip === clip.id).length;
            }
            return next;
          });
          await h.storeTranscript(transcript(assetId, placed.seconds));
          const { seconds, ...where } = placed;
          return textResult({
            asset: assetId,
            file: path.relative(h.dir(), file).split(path.sep).join("/"),
            ...where,
            seconds: r3(seconds),
            words: words.length,
            voice: { id: voiceId, ...(voice?.name ? { name: voice.name } : {}) },
            model,
            credits: r.credits,
            ...(r.credits === 0 ? { cached: true } : {}),
            note:
              (!place ? "Not on the timeline: place the asset with patch_project." : "On the timeline; music with audio.duck goes down under it by itself.") +
              (o.captions ? "" : " It has a transcript: get_script reads its words; pass captions: true (or write subtitles.items from its words) for captions."),
          });
        },
      },
    },
    label: (name, i) => {
      const short = (s: unknown, n: number) => {
        const v = spokenText(String(s ?? ""));
        return v.length > n ? `${v.slice(0, n - 1)}…` : v;
      };
      if (name === "list_voices") return t("narration.toolVoices");
      if (name === "estimate_narration") return t("narration.toolEstimate", { seconds: String(Math.round(speechSeconds(String(i.text ?? ""), typeof i.speed === "number" ? i.speed : 1))) });
      if (name === "generate_narration") return t("narration.toolGenerate", { short: short(i.text, 50) });
      return undefined;
    },
  };
}
