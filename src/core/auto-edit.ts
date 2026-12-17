/**
 * Auto edit: the options the person marks on the card (the "chips") and the
 * `<auto-edit>` block the server writes into the assistant's prompt from them.
 *
 * Auto edit is a request to the assistant, not an engine: the block says what
 * the person turned on, what is off, which media is on the timeline (and what
 * is already known about each file: transcript, visual log), and tells the
 * assistant to follow the `chriscut-auto-edit` skill. What the person writes
 * always wins over the chips; the block states that order.
 *
 * Besides the chips the request carries a creativity level (1–4: how much the
 * assistant may decide by itself; a prompt level, not a model temperature), a
 * style (the kind of video) and the custom options that are on (created by
 * the assistant or the person, kept in learning.json: src/core/learning.ts).
 *
 * Pure (no Node): the card in the interface uses the same chips and counts.
 */
import { z } from "zod";
import { isAnimationAsset, type Project } from "../schema/project.js";
import { lengthOf, type Sources } from "./edit.js";
import { isFolderName } from "./folder-names.js";
import type { LastOptions } from "./learning.js";

export type AutoEditChipId =
  | "captions"
  | "narrator"
  | "animations"
  | "duration"
  | "keepOrder"
  | "music"
  | "cutPauses"
  | "lowerThirds"
  | "hook"
  | "voice"
  | "reframe"
  | "removeBackground"
  | "endLogo"
  | "calmPace"
  | "dynamicPace"
  | "bestTakes"
  | "speechZoom"
  | "libraryMedia"
  | "broll"
  | "beatCuts";

export interface AutoEditChip {
  id: AutoEditChipId;
  /** A toggle, or a number the person types (off while empty). */
  kind: "toggle" | "number";
  /** On for a project that has no saved choice yet (toggles only; a number starts off). */
  default: boolean;
  /** Behind the card's "more…" chip. */
  more?: boolean;
  /** Turning this one on turns that one off (two paces cannot both be asked). */
  excludes?: AutoEditChipId;
  /** A number chip's limits and the value offered when it is turned on. */
  number?: { min: number; max: number; suggested: number };
  /** The option's name in the block's `options:` line. */
  key: string;
  /** What it asks of the assistant (English, for the block). `{n}`: the number; `{format}`: the reframe target. */
  meaning: string;
}

/** The chips, in the order the card shows them. */
export const AUTO_EDIT_CHIPS: readonly AutoEditChip[] = [
  { id: "captions", kind: "toggle", default: true, key: "captions", meaning: "captions for all speech, in the project's caption style (or the one the memories ask for)" },
  { id: "narrator", kind: "toggle", default: false, key: "narrator", meaning: "a narration you write, spoken by a synthetic voice, laid over the footage" },
  { id: "animations", kind: "toggle", default: false, key: "animations", meaning: "motion graphics where they help the story: a title, callouts, an end card, transitions" },
  { id: "duration", kind: "number", default: false, number: { min: 3, max: 3600, suggested: 60 }, key: "duration", meaning: "the finished edit lasts about {n} s (within 5%)" },
  { id: "keepOrder", kind: "toggle", default: false, key: "keep_order", meaning: "keep the clips in the order they have on the timeline; only trim and cut inside them" },
  { id: "music", kind: "toggle", default: false, key: "music", meaning: "background music (the timeline's own, else one from the catalog), ducked under speech and ending with the video" },
  { id: "cutPauses", kind: "toggle", default: true, key: "cut_pauses", meaning: "cut long pauses, fillers, repetitions and bad takes" },
  { id: "lowerThirds", kind: "toggle", default: false, key: "lower_thirds", meaning: "a lower third with the name the first time each person speaks (names from the memories or the conversation; ask once when unknown)" },
  { id: "hook", kind: "toggle", default: false, key: "hook", meaning: "open with the strongest moment, inside the first 3 seconds" },
  { id: "voice", kind: "toggle", default: false, key: "voice", meaning: "clean the voice (audio.voice) of the clips with speech" },
  { id: "reframe", kind: "toggle", default: false, key: "reframe", meaning: "change the format to {format} and frame every clip for it (cover with the subject kept in the frame, crop, zoom or a blurred backdrop)" },
  { id: "removeBackground", kind: "toggle", default: false, more: true, key: "remove_background", meaning: "remove the background (cutout) where a person should stand over other footage" },
  { id: "endLogo", kind: "toggle", default: false, more: true, key: "end_logo", meaning: "end with the logo (from the timeline or the resources)" },
  { id: "calmPace", kind: "toggle", default: false, more: true, excludes: "dynamicPace", key: "calm_pace", meaning: "a calm pace: longer shots, soft transitions" },
  { id: "dynamicPace", kind: "toggle", default: false, more: true, excludes: "calmPace", key: "dynamic_pace", meaning: "a dynamic pace: short shots, quick cuts, punch-ins" },
  { id: "bestTakes", kind: "toggle", default: false, more: true, key: "best_takes", meaning: "keep only the best take of each repeated passage or shot" },
  { id: "speechZoom", kind: "toggle", default: false, more: true, key: "speech_zoom", meaning: "zoom in on the speaker at the key sentences" },
  { id: "libraryMedia", kind: "toggle", default: false, more: true, key: "library_media", meaning: "media of the library that is not on the timeline may be used too (as b-roll)" },
  { id: "broll", kind: "toggle", default: false, more: true, key: "broll", meaning: "cover speech with shots that show what is said, and hide the jump cuts with them (from the timeline's footage; the library's too when library_media is on)" },
  { id: "beatCuts", kind: "toggle", default: false, more: true, key: "beat_cuts", meaning: "cut the shots without speech on the beats of the music" },
];

/** How much the assistant may decide by itself. */
export type AutoEditCreativity = 1 | 2 | 3 | 4;
export const AUTO_EDIT_CREATIVITY: readonly { level: AutoEditCreativity; key: string; meaning: string }[] = [
  { level: 1, key: "faithful", meaning: "do exactly what is on; an option that is off means do not do it; keep the material as it is" },
  { level: 2, key: "balanced", meaning: "the story's order and invisible craft; an option that is off is not done, but may be suggested in the report" },
  { level: 3, key: "creative", meaning: "choose a concept and a style and build for them; a free option that is off may be used when it serves the concept" },
  { level: 4, key: "bold", meaning: "you may reinterpret the material (cold open, non-linear order, montage on the beat, a caption animation made for this video)" },
];
/** The kinds of video the base skill has a recipe for (assets/agent-skills/chriscut/references/styles.md). */
export const AUTO_EDIT_STYLES = ["reels", "talking_head", "interview", "institutional", "documentary", "vlog", "tutorial", "event", "promo"] as const;
export type AutoEditStyle = (typeof AUTO_EDIT_STYLES)[number] | "auto";

/** A custom option that is on, as the request carries it (the server replaces label and meaning by the stored ones). */
export interface AutoEditCustom {
  id: string;
  label: string;
  meaning: string;
}

type ToggleId = Exclude<AutoEditChipId, "duration">;
/** What the person marked: every toggle, the target length in seconds (null: none), the creativity level, the style and the custom options that are on. */
export type AutoEditOptions = Record<ToggleId, boolean> & { duration: number | null; creativity: AutoEditCreativity; style: AutoEditStyle; custom: AutoEditCustom[] };

const DURATION = AUTO_EDIT_CHIPS.find((c) => c.id === "duration")!.number!;
const TOGGLES = AUTO_EDIT_CHIPS.filter((c) => c.kind === "toggle");

/** The options as sent with a chat message: missing ones take their default, unknown ones are dropped. */
export const AutoEditOptionsSchema: z.ZodType<AutoEditOptions, unknown> = z
  .object({
    ...(Object.fromEntries(TOGGLES.map((c) => [c.id, z.boolean().default(c.default)])) as Record<ToggleId, z.ZodDefault<z.ZodBoolean>>),
    duration: z.number().finite().min(DURATION.min).max(DURATION.max).nullable().default(null),
    creativity: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]).default(2),
    style: z.enum(["auto", ...AUTO_EDIT_STYLES]).default("auto"),
    custom: z
      .array(z.object({ id: z.string().min(1).max(40), label: z.string().min(2).max(40), meaning: z.string().min(10).max(300) }))
      .max(12)
      .default([]),
  })
  // Two paces at once say nothing: the later one in the list gives way.
  .transform((o) => {
    for (const c of AUTO_EDIT_CHIPS) if (c.excludes && o[c.id as ToggleId] && o[c.excludes as ToggleId]) o[c.excludes as ToggleId] = false;
    return o;
  });

/** Validated options (throws, naming the field, on a wrong type or a duration out of range). */
export function parseAutoEditOptions(raw: unknown): AutoEditOptions {
  const r = AutoEditOptionsSchema.safeParse(raw ?? {});
  if (!r.success) throw new Error(r.error.issues.map((i) => `${i.path.join(".") || "options"}: ${i.message}`).join("; "));
  return r.data;
}

/** The options of a project that has no saved choice. */
export function autoEditDefaults(): AutoEditOptions {
  return parseAutoEditOptions({});
}

/** Is this chip on? (A number chip is on while it has a value.) */
export function chipOn(o: AutoEditOptions, id: AutoEditChipId): boolean {
  return id === "duration" ? o.duration !== null : o[id];
}

/** The format the "reframe" chip changes to: vertical from a horizontal or square edit, horizontal from a vertical one. */
export function reframeTarget(format: { width: number; height: number }): { aspect: "9:16" | "16:9"; width: number; height: number } {
  return format.height > format.width ? { aspect: "16:9", width: 1920, height: 1080 } : { aspect: "9:16", width: 1080, height: 1920 };
}

// ------------------------------------------------------------------ the marks that stay for the next edit

/**
 * The card's options for this project from what was marked last time, in any project
 * (`learning.autoEdit.last`). Ids that no longer exist are ignored. "reframe" is the one
 * exception: it flips the format, so it is on only when this project's target is the one it
 * pointed at when it was marked (marked for a horizontal project, it must not turn the next,
 * already vertical, project into 16:9). `customIds`: the custom chips that exist and show in
 * this project. Creativity and style are not part of `last`: they have their own fields.
 */
export function optionsFromLast(
  last: LastOptions,
  ctx: { format: { width: number; height: number }; custom: readonly AutoEditCustom[]; creativity?: AutoEditCreativity; style?: string },
): { options: AutoEditOptions; seconds: number; more: boolean } {
  const on = new Set(last.on);
  const raw: Record<string, unknown> = {};
  for (const c of TOGGLES) raw[c.id] = c.id === "reframe" ? on.has("reframe") && reframeTarget(ctx.format).aspect === last.reframeTarget : on.has(c.id);
  const inRange = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n >= DURATION.min && n <= DURATION.max;
  raw.duration = inRange(last.duration) ? last.duration : null;
  raw.custom = ctx.custom.filter((c) => on.has(c.id)).slice(0, 12);
  if (ctx.creativity) raw.creativity = ctx.creativity;
  if (ctx.style && (ctx.style === "auto" || (AUTO_EDIT_STYLES as readonly string[]).includes(ctx.style))) raw.style = ctx.style;
  const options = parseAutoEditOptions(raw);
  return { options, seconds: inRange(last.seconds) ? last.seconds : (options.duration ?? DURATION.suggested), more: !!last.more };
}

/**
 * What to remember of the card's marks (`learning.autoEdit.last`). `keep`: marks of options that
 * do not show in this project (hidden because they cannot apply here, or another project's
 * custom chip): they stay as they were, not forgotten.
 */
export function lastFromOptions(options: AutoEditOptions, o: { seconds: number; more: boolean; format: { width: number; height: number }; keep?: readonly string[] }): LastOptions {
  const on = [...TOGGLES.filter((c) => options[c.id as ToggleId]).map((c) => c.id as string), ...options.custom.map((c) => c.id)];
  for (const id of o.keep ?? []) if (!on.includes(id)) on.push(id);
  return {
    on: on.slice(0, 60),
    duration: options.duration,
    seconds: Math.min(DURATION.max, Math.max(DURATION.min, Math.round(o.seconds) || DURATION.suggested)),
    ...(options.reframe ? { reframeTarget: reframeTarget(o.format).aspect } : {}),
    more: o.more,
  };
}

// ------------------------------------------------------------------ the media on the timeline

/** One clip of the timeline, as the block lists it. */
export interface AutoEditClip {
  clip: string;
  asset: string;
  /** The asset's name (or its file's). */
  name: string;
  path: string;
  type: Project["assets"][number]["type"];
  track: string;
  trackName?: string;
  /** Timeline seconds. */
  start: number;
  end: number;
  /** Source seconds shown (video and audio). */
  source?: { in: number; out: number; length: number };
  hasAudio: boolean;
  /** An audio file that looks like background music (ducked, or kept in a music folder): never transcribed on its own. */
  music: boolean;
  /** "none": nothing to transcribe (no sound, an image, an animation, music). */
  transcript: "ready" | "missing" | "none";
  /** "none": nothing to log (not a video), or the editor has no visual log. */
  visualLog: "ready" | "missing" | "none";
  /** The file is not on disk. */
  missing?: boolean;
}

export interface AutoEditContext {
  clips: AutoEditClip[];
  format: { width: number; height: number; fps: number };
  /** Current length of the edit (s). */
  duration: number;
  /** Other library files (not on the timeline), by count. */
  offTimeline: number;
}

/** What is known about the files: which have a transcript, which a visual log (null: this editor has none). */
export interface AutoEditKnown {
  transcribed: Iterable<string>;
  visualLogs: Iterable<string> | null;
}

/** Does this audio asset look like background music rather than speech? */
export function likelyMusic(p: Project, assetId: string): boolean {
  const a = p.assets.find((x) => x.id === assetId);
  if (!a || a.type !== "audio") return false;
  if (a.path.split(/[\\/]/).some((seg) => isFolderName("music", seg))) return true;
  const clips = p.clips.filter((c) => c.asset === assetId);
  return clips.length > 0 && clips.every((c) => !!c.audio?.duck);
}

/** The timeline's clips in order (by start, then by track as listed in the project), with what is known about each file. */
export function autoEditContext(p: Project, sources: Sources, known: AutoEditKnown, frame: { width: number; height: number }): AutoEditContext {
  const src = (id: string) => (sources instanceof Map ? sources.get(id) : sources[id]);
  const transcribed = new Set(known.transcribed);
  const logs = known.visualLogs ? new Set(known.visualLogs) : null;
  const trackAt = new Map(p.tracks.map((t, i) => [t.id, i]));
  const clips: AutoEditClip[] = [];
  for (const c of p.clips) {
    const a = p.assets.find((x) => x.id === c.asset);
    if (!a) continue;
    const s = src(a.id);
    let len = 0;
    try {
      len = lengthOf(c, sources, p.assets);
    } catch {
      /* a clip without out/duration whose file is missing */
    }
    const av = a.type === "video" || a.type === "audio";
    const hasAudio = av && !!s?.hasAudio;
    const music = likelyMusic(p, a.id);
    const track = p.tracks.find((t) => t.id === c.track);
    clips.push({
      clip: c.id,
      asset: a.id,
      name: a.name ?? a.path.split(/[\\/]/).pop() ?? a.id,
      path: a.path,
      type: a.type,
      track: c.track,
      ...(track?.name ? { trackName: track.name } : {}),
      start: c.start,
      end: c.start + len,
      ...(av && s ? { source: { in: c.in, out: c.in + len * (c.speed ?? 1), length: s.duration } } : {}),
      hasAudio,
      music,
      transcript: !hasAudio || music ? "none" : transcribed.has(a.id) ? "ready" : "missing",
      visualLog: !logs || a.type !== "video" || !s ? "none" : logs.has(a.id) ? "ready" : "missing",
      ...(s || isAnimationAsset(a) ? {} : { missing: true }),
    });
  }
  clips.sort((x, y) => x.start - y.start || (trackAt.get(x.track) ?? 0) - (trackAt.get(y.track) ?? 0));
  const used = new Set(clips.map((c) => c.asset));
  return {
    clips,
    format: { width: frame.width, height: frame.height, fps: p.format.fps },
    duration: Math.max(0, ...clips.map((c) => c.end), ...p.subtitles.items.map((s) => s.end)),
    offTimeline: p.assets.filter((a) => !used.has(a.id)).length,
  };
}

/**
 * Options that make no sense for this timeline: hidden on the card and sent as off (their
 * remembered mark stays for the next project). Needing something that is missing (a key, a
 * model) is another matter: that option stays, with a warning mark.
 */
export function inapplicableChips(ctx: AutoEditContext): AutoEditChipId[] {
  const out = new Set<AutoEditChipId>();
  const speech = ctx.clips.some((c) => c.hasAudio && !c.music);
  const pictures = ctx.clips.some((c) => c.type === "video" || c.type === "image");
  const videoFiles = new Set(ctx.clips.filter((c) => c.type === "video").map((c) => c.asset)).size;
  if (!speech) for (const id of ["captions", "cutPauses", "lowerThirds", "bestTakes", "speechZoom", "voice"] as const) out.add(id);
  if (!pictures) for (const id of ["reframe", "removeBackground", "speechZoom", "calmPace", "dynamicPace"] as const) out.add(id);
  if (ctx.offTimeline === 0) out.add("libraryMedia");
  if (ctx.clips.length <= 1) out.add("keepOrder");
  // B-roll over speech needs speech and something else to show.
  if (!speech || videoFiles < 2) out.add("broll");
  return AUTO_EDIT_CHIPS.filter((c) => out.has(c.id)).map((c) => c.id);
}

/** The options with the ones that cannot apply turned off (what the card sends). */
export function withoutInapplicable(options: AutoEditOptions, ctx: AutoEditContext): AutoEditOptions {
  const next = { ...options };
  for (const id of inapplicableChips(ctx)) {
    if (id === "duration") next.duration = null;
    else next[id] = false;
  }
  return next;
}

/** The card's marks: files on the timeline, and how many of those that need one have a transcript / a visual log. */
export function autoEditCounts(ctx: AutoEditContext): { files: number; transcripts: { ready: number; total: number }; visualLogs: { ready: number; total: number } } {
  const per = new Map<string, AutoEditClip>();
  for (const c of ctx.clips) if (!per.has(c.asset)) per.set(c.asset, c);
  const files = [...per.values()];
  const count = (k: "transcript" | "visualLog") => ({ ready: files.filter((f) => f[k] === "ready").length, total: files.filter((f) => f[k] !== "none").length });
  return { files: files.length, transcripts: count("transcript"), visualLogs: count("visualLog") };
}

// ------------------------------------------------------------------ the block

const sec = (n: number) => `${n.toFixed(2)} s`;
const range = (a: number, b: number) => `${a.toFixed(2)}–${b.toFixed(2)} s`;

const TYPE_NAMES: Record<string, string> = { video: "video", image: "image", audio: "audio", hyperframes: "HyperFrames animation", remotion: "Remotion animation" };

function clipLine(c: AutoEditClip, i: number, logs: boolean): string {
  const parts = [
    `${i + 1}. clip "${c.clip}"`,
    `${c.music ? "music" : (TYPE_NAMES[c.type] ?? c.type)} "${c.asset}" (${c.name}${c.source ? `, ${sec(c.source.length)} long` : ""})`,
    `${c.source ? `source ${range(c.source.in, c.source.out)} → ` : ""}timeline ${range(c.start, c.end)}`,
    `track "${c.track}"${c.trackName ? ` (${c.trackName})` : ""}`,
  ];
  if (c.missing) parts.push("file missing");
  else if (c.type === "video" || c.type === "audio") {
    parts.push(`sound: ${c.hasAudio ? "yes" : "no"}`);
    if (c.transcript !== "none") parts.push(`transcript: ${c.transcript}`);
    if (logs && c.visualLog !== "none") parts.push(`visual log: ${c.visualLog}`);
  }
  return `  ${parts.join(" · ")}`;
}

/**
 * The `<auto-edit>` block of an auto edit request, written into the assistant's prompt next to the
 * `<editor>` block. `hasText`: the person wrote something besides marking the options.
 */
export function autoEditBlock(options: AutoEditOptions, ctx: AutoEditContext, o: { hasText?: boolean; recent?: string[]; resources?: string[] } = {}): string {
  const target = reframeTarget(ctx.format);
  const meaning = (c: AutoEditChip) =>
    c.meaning.replace("{n}", String(options.duration ?? "")).replace("{format}", `${target.aspect} (${target.width}×${target.height})`);
  const value = (c: AutoEditChip) => (c.id === "duration" ? (options.duration === null ? "off" : String(options.duration)) : c.id === "reframe" ? (options.reframe ? target.aspect : "off") : options[c.id as ToggleId] ? "on" : "off");
  const on = AUTO_EDIT_CHIPS.filter((c) => chipOn(options, c.id));
  const off = AUTO_EDIT_CHIPS.filter((c) => !chipOn(options, c.id));
  const counts = autoEditCounts(ctx);
  const logs = ctx.clips.some((c) => c.visualLog !== "none");
  const level = AUTO_EDIT_CREATIVITY.find((c) => c.level === options.creativity) ?? AUTO_EDIT_CREATIVITY[1];
  const custom = options.custom ?? [];
  const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();
  const recent = (o.recent ?? []).map((r) => oneLine(r).slice(0, 160)).filter(Boolean).slice(0, 5);
  const lines = [
    "This message is an auto edit request: build the finished edit from the media on the timeline, with any feature of the editor that serves the video. Follow the `chriscut-auto-edit` skill (in this message as a <skill> block the first time; otherwise read it with read_skill).",
    "priority: the person's text (this message, then the conversation so far) > the options that are on (and the style) > the project memory > the global memory > the creativity level > the style's recipe and the skill's defaults. When two of them conflict, the stronger one wins; say so in one line of the report.",
    `creativity: ${level.level} (${level.key}) — ${level.meaning}. Paid features and a format change are never done by yourself at any level.`,
    `options: ${AUTO_EDIT_CHIPS.map((c) => `${c.key}=${value(c)}`).join(" ")} style=${options.style ?? "auto"}${custom.length ? ` custom=${custom.length}` : ""}`,
    ...(on.length || custom.length ? ["on:", ...on.map((c) => `- ${c.key}: ${meaning(c)}`), ...custom.map((c) => `- custom "${oneLine(c.label)}": ${oneLine(c.meaning)}`)] : ["on: nothing"]),
    ...(off.length ? [`off (not asked for: leave these out unless the person's text asks for them): ${off.map((c) => c.key).join(", ")}`] : []),
    ...(ctx.clips.length
      ? ["media (in timeline order; everything listed is material for the edit):", ...ctx.clips.map((c, i) => clipLine(c, i, logs))]
      : ["media: the timeline is empty (nothing to edit yet: say so and ask which files to use)"]),
    [
      `files on the timeline: ${counts.files}`,
      counts.transcripts.total ? `transcripts ready: ${counts.transcripts.ready} of ${counts.transcripts.total}` : "",
      counts.visualLogs.total ? `visual logs ready: ${counts.visualLogs.ready} of ${counts.visualLogs.total}` : "",
      ctx.offTimeline ? `library files not on the timeline: ${ctx.offTimeline}${options.libraryMedia ? "" : " (not material, unless the person's text says so)"}` : "",
    ]
      .filter(Boolean)
      .join(" · "),
    ...(o.resources?.length
      ? ["resources (the person's own reusable media, not on the timeline; use what fits before making or downloading anything new; place with use_recurso):", ...o.resources]
      : []),
    `format: ${ctx.format.width}×${ctx.format.height}, ${ctx.format.fps} fps · current length: ${sec(ctx.duration)}`,
    ...(recent.length
      ? [
          "recent requests (what the person typed in earlier auto edits; when this message repeats one of them in substance, save it as an option with save_auto_edit_chip):",
          ...recent.map((r) => `- "${r.replace(/"/g, "'")}"`),
        ]
      : []),
    o.hasText === false ? "The person wrote nothing besides the options: follow them." : "The person's own text follows this block: it wins over the options.",
  ];
  return `<auto-edit>\n${lines.join("\n")}\n</auto-edit>\n\n`;
}

// ------------------------------------------------------------------ a run

/** One step of a run, as the assistant reports it (auto_edit_progress) and the card shows it. */
export interface AutoEditStep {
  id: string;
  label: string;
  state: "pending" | "running" | "done" | "error";
  /** 0–1, for a running step that knows how far it is. */
  progress?: number;
  note?: string;
}

/**
 * An auto edit, from the checkpoint to its report. `running` while the assistant works;
 * `done` once it reported; `stopped` when its turn ended without a report (stopped by the
 * person, or an error). The checkpoint stays until the next run starts.
 */
export interface AutoEditRun {
  id: string;
  /** When the checkpoint was made (ms). */
  at: number;
  title?: string;
  state: "running" | "done" | "stopped";
  /** The options of the request (a run the assistant started by itself has none). */
  options?: AutoEditOptions;
  steps: AutoEditStep[];
  report?: string;
  /** The checkpoint was restored ("Undo auto edit"), and when (ms). */
  undone?: boolean;
  undoneAt?: number;
  /** The memories the assistant said it is following (memory_applied), at most 12. */
  memories?: AutoEditMemory[];
  /** Follow-ups the assistant made for this edit (sent with the report), at most 4. */
  refinements?: AutoEditRefinement[];
}

export interface AutoEditMemory {
  scope: "global" | "project";
  id: string;
  text: string;
}

/** A follow-up button of the card: a short label and the request it sends. */
export interface AutoEditRefinement {
  label: string;
  message: string;
}
