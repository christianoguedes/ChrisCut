/**
 * The brief of the "New animation" window: the plan the person approves before
 * anything is generated (format, cast or content, script, voices). The window,
 * the server and the assistant share it; `brief.json` in the animation's folder
 * holds the approved one.
 *
 * Pure: also runs in the browser (no Node imports).
 */
import { z } from "zod";
import { CAST_SCALES, CastMemberSchema, CastVoiceSchema, VOICE_TONES, type CastMember, type CastVoice, type VoiceTone } from "../schema/project.js";

export const BRIEF_VERSION = 1;

export const ANIM_TYPES = ["explainer", "data", "story", "title", "list", "comparison"] as const;
export type AnimType = (typeof ANIM_TYPES)[number];
export const ANIM_PLACEMENTS = ["full", "over", "half"] as const;
export const ANIM_GEN_MODES = ["editable", "ai"] as const;
export type AnimGenMode = (typeof ANIM_GEN_MODES)[number];
export const RENDER_TIERS = ["draft", "good", "best"] as const;
export const VOICE_MODES = ["eleven", "own", "none"] as const;
export type VoiceMode = (typeof VOICE_MODES)[number];
/** Text-to-speech models: `expressive` reads tone tags, `fast` costs half and ignores them. */
export const TTS_MODELS = { expressive: "eleven_v3", fast: "eleven_flash_v2_5" } as const;
export type TtsModel = keyof typeof TTS_MODELS;

/** The fields of a scene the person can lock: a new suggestion never changes them. */
export const SCENE_FIELDS = ["line", "dur", "set", "who", "recipe", "camera", "speaker", "tone"] as const;
export type SceneField = (typeof SCENE_FIELDS)[number];

/** Who speaks a scene: the narrator, a role's id, or nobody. */
export const NARRATOR = "narrator";

export const BriefSceneSchema = z.object({
  id: z.string().min(1).max(40),
  /** Seconds. */
  dur: z.number().positive().max(600),
  /** What is said (with a voice) or written on screen (without). */
  line: z.string().max(600).default(""),
  /** Alternative lines the AI offered. */
  alt: z.array(z.string().max(600)).max(4).default([]),
  /** The set, in a few words. */
  set: z.string().max(200).default(""),
  /** Role ids on screen. */
  who: z.array(z.string()).default([]),
  /** The recipe (a known move such as "count-up", "pie-fill", "walk-in"), or a short description. */
  recipe: z.string().max(200).default(""),
  /** The camera, in words ("close on Ana", "wide", "push in"). */
  camera: z.string().max(200).default(""),
  /** `"narrator"`, a role id, or null (nobody speaks). */
  speaker: z.string().nullable().default(null),
  /** The tone of this scene's voice; null = the speaker's own. */
  tone: z.enum(VOICE_TONES).nullable().default(null),
  /** Fields the person set: the AI keeps them. */
  locks: z.array(z.enum(SCENE_FIELDS)).default([]),
});
export type BriefScene = z.output<typeof BriefSceneSchema>;

export const BriefRoleSchema = z.object({
  id: z.string().min(1).max(40),
  /** What the role is in the story ("the saver", "the doubter"). */
  role: z.string().max(120).default(""),
  /** The cast member playing it: one of the project's (`castId`), or a new one (`member`, saved on approval). */
  castId: z.string().nullable().default(null),
  member: CastMemberSchema.optional(),
});
export type BriefRole = z.output<typeof BriefRoleSchema>;

/** A text or number that goes on screen, with where it came from. */
export const BriefFieldSchema = z.object({
  id: z.string().min(1).max(40),
  label: z.string().max(80),
  value: z.string().max(300),
  /** "said at 0:12", "calculated", "typed"… */
  source: z.string().max(120).default(""),
  locked: z.boolean().default(false),
});
export type BriefField = z.output<typeof BriefFieldSchema>;

export const AnimBriefSchema = z.object({
  version: z.literal(BRIEF_VERSION).default(BRIEF_VERSION),
  name: z.string().min(1).max(80),
  idea: z.string().max(2000).default(""),
  type: z.enum(ANIM_TYPES).default("explainer"),
  /** Seconds the whole animation lasts. */
  duration: z.number().positive().max(600),
  /** The stretch of the timeline it covers, when it came from a selection. */
  range: z.object({ start: z.number().min(0), end: z.number().positive() }).nullable().default(null),
  dim: z.enum(["2d", "3d"]).default("2d"),
  /** The look, in words ("flat colours", "clay toys"). */
  look: z.string().max(200).default(""),
  placement: z.enum(ANIM_PLACEMENTS).default("full"),
  /** 3D only: the render's quality tier. */
  render: z.enum(RENDER_TIERS).default("good"),
  gen: z.enum(ANIM_GEN_MODES).default("editable"),
  /** The interface's language: what the animation's texts are written in. */
  language: z.string().max(20).default("en"),
  roles: z.array(BriefRoleSchema).default([]),
  fields: z.array(BriefFieldSchema).default([]),
  /** The AI's check of the numbers said (null when there are none). */
  numberCheck: z.object({ ok: z.boolean(), note: z.string().max(400) }).nullable().default(null),
  scenes: z.array(BriefSceneSchema).min(1).max(40),
  voice: z
    .object({
      mode: z.enum(VOICE_MODES).default("none"),
      model: z.enum(["expressive", "fast"]).default("expressive"),
      narrator: CastVoiceSchema.nullable().default(null),
    })
    .prefault({}),
});
export type AnimBrief = z.output<typeof AnimBriefSchema>;
export type AnimBriefInput = z.input<typeof AnimBriefSchema>;

export function parseBrief(data: unknown): AnimBrief {
  return AnimBriefSchema.parse(data);
}

// ------------------------------------------------------------------ durations

const STEP = 0.5;
const roundTo = (v: number, step: number) => Math.round(v / step) * step;
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

/**
 * Durations that add up to `target`: the ones the person locked stay; the rest
 * are scaled, rounded to half seconds (never below one step), and the rounding
 * remainder goes to the longest free scene. When the locked ones alone pass the
 * target, nothing is changed (a check says so).
 */
export function fitDurations<S extends Pick<BriefScene, "dur" | "locks">>(scenes: S[], target: number, step = STEP): S[] {
  const free = scenes.map((s, i) => (s.locks.includes("dur") ? -1 : i)).filter((i) => i >= 0);
  if (!free.length) return scenes;
  const locked = sum(scenes.filter((s) => s.locks.includes("dur")).map((s) => s.dur));
  const room = target - locked;
  if (room < step * free.length - 1e-9) return scenes;
  const freeSum = sum(free.map((i) => scenes[i].dur)) || free.length;
  const k = room / freeSum;
  const out = scenes.map((s) => ({ ...s }));
  for (const i of free) out[i].dur = Math.max(step, roundTo((scenes[i].dur || 1) * k, step));
  let rest = Math.round((room - sum(free.map((i) => out[i].dur))) / step) * step;
  // The remainder (a few steps at most) goes to the longest free scene that can take it.
  const order = [...free].sort((a, b) => out[b].dur - out[a].dur);
  for (const i of order) {
    if (Math.abs(rest) < 1e-9) break;
    const next = Math.max(step, out[i].dur + rest);
    rest -= next - out[i].dur;
    out[i].dur = next;
  }
  return out;
}

export const sceneStarts = (scenes: Pick<BriefScene, "dur">[]): number[] => {
  let t = 0;
  return scenes.map((s) => {
    const at = t;
    t += s.dur;
    return at;
  });
};

// ------------------------------------------------------------------ speech

/** Text without tone tags (`[excited]`) and extra spaces: what is actually said. */
export const spokenText = (text: string): string => text.replace(/\[[^\]]*\]/g, " ").replace(/\s+/g, " ").trim();

/** Characters per second of an average voice at speed 1 (Portuguese and English alike, close enough to plan). */
export const SPEECH_CPS = 14.5;
/** Most characters per second a person reads comfortably. */
export const READING_CPS = 18;

/** How long the line takes to say, before the real voice exists. */
export const speechSeconds = (text: string, speed = 1): number => spokenText(text).length / (SPEECH_CPS * speed);
/** Characters per second a line on screen asks of the reader. */
export const readingCps = (text: string, dur: number): number => (dur > 0 ? spokenText(text).length / dur : Infinity);

const TONE_TAGS: Record<VoiceTone, string> = {
  calm: "calm",
  excited: "excited",
  serious: "serious",
  curious: "curious",
  surprised: "surprised",
  skeptical: "skeptical",
  confident: "confident",
  laughing: "laughs",
  whispering: "whispers",
};
/** The audio tag the expressive model reads for a tone. */
export const toneTag = (tone: VoiceTone): string => `[${TONE_TAGS[tone]}]`;

/** The voice that says a scene (the narrator's, or the role's cast member's). */
export function sceneVoice(brief: Pick<AnimBrief, "roles" | "voice">, scene: Pick<BriefScene, "speaker">, cast: CastMember[] = []): CastVoice | null {
  if (!scene.speaker) return null;
  if (scene.speaker === NARRATOR) return brief.voice.narrator;
  const role = brief.roles.find((r) => r.id === scene.speaker);
  if (!role) return null;
  return role.member?.voice ?? cast.find((c) => c.id === role.castId)?.voice ?? null;
}

/** The scene's tone: its own, or the voice's default. */
export const sceneTone = (scene: Pick<BriefScene, "tone">, voice: CastVoice | null): VoiceTone | null => scene.tone ?? voice?.tone ?? null;

/** The exact text sent to text to speech: the tone tag first (expressive model only), then the line. */
export function ttsText(line: string, tone: VoiceTone | null, model: TtsModel): string {
  const said = spokenText(line);
  if (!said) return "";
  return model === "expressive" && tone ? `${toneTag(tone)} ${said}` : said;
}

/** Credits a text costs (ElevenLabs: one per character, half on the fast model). */
export const ttsCredits = (text: string, model: TtsModel): number => Math.ceil(text.length * (model === "fast" ? 0.5 : 1));

/** Credits of every scene with a voice. */
export function briefCredits(brief: AnimBrief, cast: CastMember[] = []): number {
  if (brief.voice.mode !== "eleven") return 0;
  return sum(
    brief.scenes.map((s) => {
      const v = sceneVoice(brief, s, cast);
      return v ? ttsCredits(ttsText(s.line, sceneTone(s, v), brief.voice.model), brief.voice.model) : 0;
    }),
  );
}

// ------------------------------------------------------------------ checks

export type BriefCheckId =
  | "total"
  | "lockedTooLong"
  | "reading"
  | "voiceFit"
  | "voiceTotal"
  | "noVoice"
  | "emptyLine"
  | "unknownRole"
  | "libraryOnFree"
  | "freeLicense"
  | "credits"
  | "numbers";

export type BriefCheck = {
  id: BriefCheckId;
  /** `error` blocks the approval; `warn` and `info` do not. */
  level: "error" | "warn" | "info";
  /** The scene's index, for checks about one scene. */
  scene?: number;
  /** Values for the message. */
  values?: Record<string, string | number>;
};

export type BriefContext = {
  cast?: CastMember[];
  /** The ElevenLabs account's tier (`"free"`, `"creator"`…), null when unknown. */
  tier?: string | null;
  /** Credits left this month, null when unknown. */
  creditsLeft?: number | null;
  /** The real length of each scene's voice (s), once generated, by scene id. */
  voiceSeconds?: Record<string, number>;
};

const round1 = (v: number) => Math.round(v * 10) / 10;

/** Everything that is off in a brief, for the window's checks and the approval. */
export function briefChecks(brief: AnimBrief, ctx: BriefContext = {}): BriefCheck[] {
  const out: BriefCheck[] = [];
  const cast = ctx.cast ?? [];
  const total = sum(brief.scenes.map((s) => s.dur));
  if (Math.abs(total - brief.duration) > 0.05) {
    const locked = sum(brief.scenes.filter((s) => s.locks.includes("dur")).map((s) => s.dur));
    out.push({ id: locked > brief.duration + 0.05 ? "lockedTooLong" : "total", level: "error", values: { total: round1(total), target: round1(brief.duration) } });
  }
  const roleIds = new Set(brief.roles.map((r) => r.id));
  const voiced = brief.voice.mode === "eleven";
  let voiceTotal = 0;
  brief.scenes.forEach((s, i) => {
    for (const w of s.who) if (!roleIds.has(w)) out.push({ id: "unknownRole", level: "error", scene: i, values: { role: w } });
    if (s.speaker && s.speaker !== NARRATOR && !roleIds.has(s.speaker)) out.push({ id: "unknownRole", level: "error", scene: i, values: { role: s.speaker } });
    if (brief.voice.mode === "none") {
      const cps = readingCps(s.line, s.dur);
      if (cps > READING_CPS) out.push({ id: "reading", level: "warn", scene: i, values: { cps: Math.round(cps) } });
      return;
    }
    if (!s.speaker) return;
    if (!spokenText(s.line)) {
      out.push({ id: "emptyLine", level: "warn", scene: i });
      return;
    }
    if (!voiced) return;
    const v = sceneVoice(brief, s, cast);
    if (!v) {
      out.push({ id: "noVoice", level: "error", scene: i, values: { speaker: s.speaker } });
      return;
    }
    if (v.category === "library" && ctx.tier === "free") out.push({ id: "libraryOnFree", level: "error", scene: i, values: { voice: v.name ?? v.voiceId } });
    const secs = ctx.voiceSeconds?.[s.id] ?? speechSeconds(s.line, v.speed);
    voiceTotal += secs;
    if (secs > s.dur + 0.15) out.push({ id: "voiceFit", level: "warn", scene: i, values: { voice: round1(secs), dur: round1(s.dur) } });
  });
  if (voiced && voiceTotal > brief.duration + 0.15) out.push({ id: "voiceTotal", level: "warn", values: { voice: round1(voiceTotal), target: round1(brief.duration) } });
  if (voiced && ctx.tier === "free") out.push({ id: "freeLicense", level: "info" });
  if (voiced && ctx.creditsLeft != null) {
    const need = briefCredits(brief, cast);
    if (need > ctx.creditsLeft) out.push({ id: "credits", level: "error", values: { need, left: ctx.creditsLeft } });
  }
  if (brief.numberCheck && !brief.numberCheck.ok) out.push({ id: "numbers", level: "warn", values: { note: brief.numberCheck.note } });
  return out;
}

export const briefBlocked = (checks: BriefCheck[]): boolean => checks.some((c) => c.level === "error");

/**
 * Durations that fit each scene's voice: a scene never shorter than what is said
 * in it (plus a breath), the rest of the time spread over the others. Scenes
 * whose duration the person locked stay.
 */
export function fitScenesToVoice(brief: AnimBrief, ctx: BriefContext = {}): BriefScene[] {
  const cast = ctx.cast ?? [];
  const need = brief.scenes.map((s) => {
    const v = sceneVoice(brief, s, cast);
    if (!v || !s.speaker) return 0;
    return roundUp((ctx.voiceSeconds?.[s.id] ?? speechSeconds(s.line, v.speed)) + 0.3);
  });
  const scenes = brief.scenes.map((s, i) => (s.locks.includes("dur") ? s : { ...s, dur: Math.max(STEP, need[i] || s.dur) }));
  const extra = brief.duration - sum(scenes.map((s) => s.dur));
  if (extra >= 0) {
    // Spare time: the silent scenes first, else everyone's breathing room.
    const silent = scenes.map((s, i) => (!s.locks.includes("dur") && !need[i] ? i : -1)).filter((i) => i >= 0);
    const take = silent.length ? silent : scenes.map((s, i) => (s.locks.includes("dur") ? -1 : i)).filter((i) => i >= 0);
    return spread(scenes, take, extra);
  }
  // Not enough time: the voice wins, the check says the total is over.
  return scenes;
}

const roundUp = (v: number) => Math.ceil(v / STEP) * STEP;

function spread(scenes: BriefScene[], idx: number[], extra: number): BriefScene[] {
  if (!idx.length || extra <= 0) return scenes;
  const out = scenes.map((s) => ({ ...s }));
  const steps = Math.round(extra / STEP);
  for (let k = 0; k < steps; k++) out[idx[k % idx.length]].dur += STEP;
  return out;
}

// ------------------------------------------------------------------ AI suggestions

/**
 * A new AI suggestion merged with what the person already set: a locked field
 * keeps its value (scenes are matched by id, else by position), locked fields on
 * screen stay, roles played by a cast member stay. The durations are then
 * fitted to the brief's duration.
 */
export function mergeSuggestion(current: AnimBrief, suggestion: AnimBrief): AnimBrief {
  const byId = new Map(current.scenes.map((s) => [s.id, s]));
  const scenes = suggestion.scenes.map((s, i) => {
    const mine = byId.get(s.id) ?? current.scenes[i];
    if (!mine?.locks.length) return s;
    const merged: BriefScene = { ...s, id: mine.id, locks: [...mine.locks] };
    for (const f of mine.locks) (merged as Record<SceneField, unknown>)[f] = mine[f];
    return merged;
  });
  // A scene the person locked something on is never dropped.
  const kept = new Set(scenes.map((s) => s.id));
  current.scenes.forEach((s, i) => {
    if (s.locks.length && !kept.has(s.id)) scenes.splice(Math.min(i, scenes.length), 0, s);
  });
  const fields = suggestion.fields.map((f) => current.fields.find((c) => c.id === f.id && c.locked) ?? f);
  for (const f of current.fields) if (f.locked && !fields.some((x) => x.id === f.id)) fields.push(f);
  const roles = suggestion.roles.map((r) => {
    const mine = current.roles.find((c) => c.id === r.id);
    return mine?.castId || mine?.member ? mine : r;
  });
  for (const r of current.roles) if (r.castId && !roles.some((x) => x.id === r.id)) roles.push(r);
  return {
    ...current,
    type: suggestion.type,
    roles,
    fields,
    numberCheck: suggestion.numberCheck,
    scenes: fitDurations(scenes, current.duration),
  };
}

/** Marks a field of a scene as the person's. */
export function lockScene(scene: BriefScene, field: SceneField): BriefScene {
  return scene.locks.includes(field) ? scene : { ...scene, locks: [...scene.locks, field] };
}

// ------------------------------------------------------------------ 3D cast

const hex = (c: string): number => parseInt(c.slice(1), 16);

/** A cast member's look as `TOY.character` options. */
export function castToToy(m: Pick<CastMember, "look">): { scale: number; skin: number; hair: string; hairColor: number; shirt: number; pants: number; shoes: number } {
  const l = m.look;
  return { scale: CAST_SCALES[l.body], skin: hex(l.skin), hair: l.hair, hairColor: hex(l.hairColor), shirt: hex(l.shirt), pants: hex(l.pants), shoes: hex(l.shoes) };
}

/** The kit's skin tones and hair colours, offered by the character builder. */
export const CAST_SKINS = ["#f6dcc4", "#f1d3b3", "#d9a77e", "#a86f4c", "#7b4a31"] as const;
export const CAST_HAIR_COLORS = ["#2b1d14", "#6b3f22", "#c98a3c", "#b9bcc2", "#1b1b1f"] as const;
export const CAST_CLOTHES = ["#f2c933", "#4f86c6", "#e0603c", "#5fa36a", "#8e6bbf", "#f7f7f4", "#2a2f3a", "#2a5f9e"] as const;

/** Every cast member the brief uses: the project's, with the new ones it creates. */
export function briefCast(brief: AnimBrief, cast: CastMember[]): CastMember[] {
  const out: CastMember[] = [];
  for (const r of brief.roles) {
    const m = r.member ?? cast.find((c) => c.id === r.castId);
    if (m && !out.some((x) => x.id === m.id)) out.push(m);
  }
  return out;
}

/** The project's cast after approving: new members added, the brief's voice choices kept on existing ones. */
export function castAfterApproval(brief: AnimBrief, cast: CastMember[]): CastMember[] {
  const out = cast.map((c) => ({ ...c }));
  for (const r of brief.roles) {
    if (!r.member) continue;
    const at = out.findIndex((c) => c.id === r.member!.id);
    if (at >= 0) out[at] = r.member;
    else out.push(r.member);
  }
  return out;
}

// ------------------------------------------------------------------ the assistant's message

const fmt = (v: number) => `${round1(v)}s`;

/**
 * The message the editor sends the assistant once the brief is approved. In
 * English (the prompt asks the model to answer in the interface's language).
 */
export function briefPrompt(brief: AnimBrief, opts: { folder: string; voices: { scene: string; file: string; seconds: number }[]; cast?: CastMember[] }): string {
  const cast = opts.cast ?? [];
  const starts = sceneStarts(brief.scenes);
  const roleName = (id: string) => {
    if (id === NARRATOR) return "Narrator";
    const r = brief.roles.find((x) => x.id === id);
    const m = r?.member ?? cast.find((c) => c.id === r?.castId);
    return m?.name ?? id;
  };
  const lines: string[] = [];
  lines.push(`Build this animation: the brief below is already approved in the Animation window, so build it directly (no new beat sheet, no questions unless something is impossible).`);
  lines.push(``);
  lines.push(`- Folder: \`${opts.folder}\` (the brief is in \`brief.json\` there${opts.voices.length ? "; the voice files and their word timings are in `voice/`" : ""}).`);
  lines.push(`- Name: ${brief.name}. Type: ${brief.type}. ${brief.dim.toUpperCase()}${brief.look ? `, ${brief.look}` : ""}. Placement: ${brief.placement}.${brief.dim === "3d" ? ` Render tier: ${brief.render}.` : ""}`);
  lines.push(`- Duration: ${fmt(brief.duration)}${brief.range ? `, over the timeline from ${fmt(brief.range.start)} to ${fmt(brief.range.end)}` : ""}.`);
  lines.push(
    brief.gen === "editable"
      ? `- Generation: EDITABLE. One element per scene and per piece, timed with data-start/data-duration so the timeline can edit them; every text, number and colour on screen is a variable the inspector edits.`
      : `- Generation: AI ONLY. Free code, one closed block; editing it later means asking you again.`,
  );
  if (brief.idea) lines.push(`- Idea: ${brief.idea}`);
  if (brief.roles.length) {
    lines.push(``, `Cast (use these looks exactly${brief.dim === "3d" ? "; the `toy` values are `TOY.character` options" : ""}):`);
    for (const r of brief.roles) {
      const m = r.member ?? cast.find((c) => c.id === r.castId);
      if (!m) continue;
      const toy = brief.dim === "3d" ? ` toy=${JSON.stringify(castToToy(m))}` : ` look=${JSON.stringify(m.look)}`;
      lines.push(`- ${r.id}: ${m.name}${r.role ? ` (${r.role})` : ""}${m.description ? `: ${m.description}` : ""}.${toy}`);
    }
  }
  if (brief.fields.length) {
    lines.push(``, `On screen (exact values):`);
    for (const f of brief.fields) lines.push(`- ${f.label}: ${f.value}${f.source ? ` (${f.source})` : ""}`);
  }
  lines.push(``, `Scenes (keep the order, the durations and the lines word for word):`);
  brief.scenes.forEach((s, i) => {
    const parts = [`${i + 1}. ${fmt(starts[i])}–${fmt(starts[i] + s.dur)}`];
    if (s.set) parts.push(`set: ${s.set}`);
    if (s.who.length) parts.push(`on screen: ${s.who.map(roleName).join(", ")}`);
    if (s.recipe) parts.push(`recipe: ${s.recipe}`);
    if (s.camera) parts.push(`camera: ${s.camera}`);
    lines.push(parts.join(" · "));
    if (s.line) {
      const v = opts.voices.find((x) => x.scene === s.id);
      const who = s.speaker ? `${roleName(s.speaker)} says` : "Text on screen";
      const tone = s.tone ? ` [${s.tone}]` : "";
      lines.push(`   ${who}${tone}: "${s.line}"${v ? ` (voice: \`voice/${v.file}\`, ${fmt(v.seconds)})` : ""}`);
    }
  });
  if (opts.voices.length) {
    lines.push(
      ``,
      `Voices: add each scene's voice file as an <audio> in the composition starting with its scene (data-start), and time the motion to the word timings in \`voice/timings.json\`.`,
    );
  } else if (brief.voice.mode === "own") {
    lines.push(``, `Voice: the person narrates over it; time the scenes to the words said in the timeline (get_script).`);
  }
  lines.push(``, `When it is built, place it on the timeline${brief.range ? " at the stretch above" : ""} and tell the person in one or two sentences.`);
  return lines.join("\n");
}
