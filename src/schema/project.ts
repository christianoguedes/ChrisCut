/**
 * The project file (`<name>.chris`, JSON; legacy: project.json) — the single
 * source of truth of an edit.
 *
 * Everything the UI, the render engine and AI agents do goes through this
 * format. Times are in seconds (floats). Positions are in pixels of the final
 * output frame (e.g. 1080x1920 for 9:16), regardless of the source or proxy
 * resolution.
 *
 * This file must stay free of Node-only imports so the browser preview can
 * import it too.
 */
import { z } from "zod";
import { DOC_VERSION, DOC_VERSION_PATTERN, upgradeDoc } from "./doc-version.js";
import { cleanLine } from "../core/clean-line.js";

export { DOC_VERSION } from "./doc-version.js";

/** Named chroma key colors offered as presets. */
export const CHROMA_PRESETS = {
  green: "#00FF00",
  blue: "#0000FF",
  magenta: "#FF00FF",
} as const;
export type ChromaPreset = keyof typeof CHROMA_PRESETS;

/** Default output sizes per aspect ratio. */
export const ASPECT_SIZES = {
  "9:16": { width: 1080, height: 1920 },
  "16:9": { width: 1920, height: 1080 },
  "1:1": { width: 1080, height: 1080 },
  "4:5": { width: 1080, height: 1350 },
} as const;
export type Aspect = keyof typeof ASPECT_SIZES;

const id = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9_.-]+$/, "use only letters, digits, '_', '-' and '.'");

const hexColor = z
  .string()
  .regex(/^#[0-9A-Fa-f]{6}$/, "expected a color like #00FF00");

/** A hex color or one of the preset names (green, blue, magenta). */
const keyColor = z.union([z.enum(["green", "blue", "magenta"]), hexColor]);

const seconds = z.number().finite().min(0);
/** Slowest and fastest playback speed of a clip. */
export const MIN_SPEED = 0.1;
export const MAX_SPEED = 10;

export const FormatSchema = z
  .object({
    aspect: z.enum(["9:16", "16:9", "1:1", "4:5"]).default("9:16"),
    /** Output width in px. Defaults from aspect (1080 or 1920). */
    width: z.number().int().min(16).max(8192).optional(),
    /** Output height in px. Defaults from aspect (1920 or 1080). */
    height: z.number().int().min(16).max(8192).optional(),
    fps: z.number().min(1).max(120).default(30),
    background: hexColor.default("#000000"),
  })
  .describe("Output format of the edit.");

export const AssetSchema = z
  .object({
    id,
    /**
     * "hyperframes": an HTML animation (HyperFrames composition); `path` is its
     * index.html (or another composition .html). The editor renders it to a
     * video with transparency and uses it like a video clip.
     * "remotion": a Remotion animation (React); `path` is the folder's
     * remotion.chris.json marker. Used like a HyperFrames animation.
     */
    type: z.enum(["video", "image", "audio", "hyperframes", "remotion"]),
    /** Path to the media file: absolute, or relative to the project file's folder. */
    path: z.string().min(1),
    name: z.string().optional(),
    /** Credit line required by the file's license (e.g. CC BY music), for the video description. */
    credit: z.string().optional(),
    /** License name, e.g. "CC BY 4.0". */
    license: z.string().optional(),
    /** Where the file came from (page URL). */
    source: z.string().optional(),
    /**
     * The person's changes to the TEXT of this file's transcript (the Text
     * screen). They never cut anything: the video stays as it is.
     */
    transcriptEdits: z
      .object({
        /** Corrected text by transcript word id (a misheard word, a name); "" hides the word from the captions. */
        text: z.record(z.string(), z.string()).optional(),
        /** Transcript word ids that start a new caption phrase (Enter in the text). */
        breaks: z.array(z.number().int().min(0)).optional(),
      })
      .optional(),
    /**
     * The people who speak in this file, by the transcript's speaker id
     * ("speaker_0" → "Ana"): the name shown in the Text screen and told to the
     * assistant. Two ids with the same name are the same person (a voice the
     * transcription split in two). An id with no entry shows as "Person N".
     */
    speakers: z.record(z.string(), z.string().min(1).max(60)).optional(),
  })
  .describe("A media file used by the edit. Clips reference assets by id.");

export const TrackSchema = z
  .object({
    id,
    name: z.string().optional(),
    hidden: z.boolean().default(false),
    muted: z.boolean().default(false),
    locked: z.boolean().default(false),
  })
  .describe("A layer. Tracks later in the `tracks` array are drawn ON TOP of earlier ones.");

export const TransformSchema = z
  .object({
    /** Center X of the clip in output px. Default: frame center. */
    x: z.number().finite().optional(),
    /** Center Y of the clip in output px. Default: frame center. */
    y: z.number().finite().optional(),
    /**
     * How the source is sized before `scale` is applied:
     * - contain: whole source visible inside the frame (default)
     * - cover: fills the frame, cropping the excess
     * - fill: stretched to the frame (ignores aspect ratio)
     * - none: native pixel size of the source (good for logos/PNGs)
     */
    fit: z.enum(["contain", "cover", "fill", "none"]).default("contain"),
    /** Zoom multiplier applied after `fit`. 1 = 100%, 2 = 200%. */
    scale: z.number().positive().max(50).default(1),
    /** Clockwise rotation in degrees. */
    rotation: z.number().finite().default(0),
    opacity: z.number().min(0).max(1).default(1),
    /** Mirror the source picture left↔right (applied before crop, key and placement). */
    flipH: z
      .boolean()
      .optional()
      .describe("Mirror the clip's source picture left↔right, before everything else (crop edges, key, position, rotation and auto reframe act on the mirrored picture). Absent = not mirrored"),
    /** Mirror the source picture top↔bottom. */
    flipV: z
      .boolean()
      .optional()
      .describe("Mirror the clip's source picture top↔bottom, before everything else (like flipH). Absent = not mirrored"),
  })
  .describe("Position/size of the clip in the output frame.");

export const ChromaKeySchema = z
  .object({
    enabled: z.boolean().default(true),
    /** Color to remove: a preset name (green, blue, magenta) or #RRGGBB. */
    color: keyColor.default("green"),
    /** How close a color must be to the key to become transparent (0.01–1). */
    similarity: z.number().min(0.01).max(1).default(0.15),
    /** Edge softness (0–1). 0 = hard edge. */
    blend: z.number().min(0).max(1).default(0.08),
  })
  .describe("Removes a solid background color (green screen) from a clip.");

/** Transform properties that can be animated with keyframes. */
export const ANIMATABLE = ["x", "y", "scale", "rotation", "opacity"] as const;
export type Animatable = (typeof ANIMATABLE)[number];
/** Everything that takes keyframes: the transform properties and the audio volume. */
/** Crop edges that take keyframes (same unit as in `crop`: fraction of the source). */
export const CROP_PROPS = ["cropLeft", "cropTop", "cropRight", "cropBottom"] as const;
export type CropProp = (typeof CROP_PROPS)[number];
/** Colour controls that take keyframes (same unit as in `color`: −1 to 1). They show only while the clip's `color` is on. */
export const COLOR_PROPS = ["exposure", "contrast", "saturation", "temperature"] as const;
export type ColorProp = (typeof COLOR_PROPS)[number];
export const KEYFRAME_PROPS = [...ANIMATABLE, "volume", ...CROP_PROPS, ...COLOR_PROPS] as const;
export type KeyProp = (typeof KEYFRAME_PROPS)[number];

export const EaseSchema = z
  .enum(["linear", "ease", "easeIn", "easeOut", "hold"])
  .describe("Interpolation from this keyframe to the next: linear, ease (in and out), easeIn, easeOut, or hold (jump at the next keyframe).");

export const KeyframeSchema = z.object({
  /** Time in seconds counted from the clip's `start` on the timeline (0 = first frame of the clip). */
  t: z.number().finite(),
  /** Value of the property at that time (same unit as in `transform`). */
  v: z.number().finite(),
  ease: EaseSchema.default("linear"),
});

const keyframeList = z.array(KeyframeSchema).min(1);

export const KeyframesSchema = z
  .object({
    x: keyframeList.optional(),
    y: keyframeList.optional(),
    scale: keyframeList.optional(),
    rotation: keyframeList.optional(),
    opacity: keyframeList.optional(),
    /** Audio volume (same unit as `audio.volume`: 1 = 100%). */
    volume: keyframeList.optional(),
    /** Crop edges (same unit as `crop.left` etc.: fraction of the source, 0–1). */
    cropLeft: keyframeList.optional(),
    cropTop: keyframeList.optional(),
    cropRight: keyframeList.optional(),
    cropBottom: keyframeList.optional(),
    /** Colour controls (same unit as `color.exposure` etc.: -1 to 1). Only while the clip's `color` is on. */
    exposure: keyframeList.optional(),
    contrast: keyframeList.optional(),
    saturation: keyframeList.optional(),
    temperature: keyframeList.optional(),
  })
  .describe("Animation. A property with keyframes ignores its value in `transform`. Before the first / after the last keyframe the value holds.");

export const TransitionSchema = z
  .object({
    /** dissolve: cross dissolve with a touching clip (see `cross`), fade from/to transparent otherwise. */
    type: z.enum(["dissolve"]).default("dissolve"),
    /** Length in seconds. */
    duration: z.number().positive().max(30).default(1),
    /**
     * true: cross dissolve with the clip touching this edge (the editor sets it
     * when the dissolve is applied on a cut). false: always fade from/to
     * transparent, even if a clip is later placed against this edge.
     * Absent (older projects, hand-written files): cross whenever a clip touches.
     */
    cross: z.boolean().optional(),
  })
  .describe("Transition at an edge of the clip.");

export const ClipAudioSchema = z.object({
  volume: z.number().min(0).max(4).default(1),
  muted: z.boolean().default(false),
  /**
   * Audio fade in / fade out at the start / end of the clip (s). Independent
   * of the transitions: a dissolve still fades the sound across the cut, and
   * the two multiply.
   */
  fadeIn: z.number().min(0).max(60).optional(),
  fadeOut: z.number().min(0).max(60).optional(),
  /**
   * "Improve voice": the clip plays a cleaned copy of its sound (noise and
   * room removed), made in `.chris-cache/voice/`; the source file is never
   * changed. Absent: the original sound. `engine` "local" runs DeepFilterNet
   * on this computer (offline, free); "elevenlabs" sends the sound to the
   * ElevenLabs Voice Isolator (online, uses the account's credits).
   * `strength` (local only): how much noise is taken away (default "medium").
   */
  voice: z
    .object({
      engine: z.enum(["local", "elevenlabs"]),
      strength: z.enum(["light", "medium", "strong"]).optional(),
    })
    .optional(),
  /**
   * Automatic ducking (background music): while someone speaks in the other
   * clips the clip goes down by `amount` dB, starting `lead` s before the
   * speech and coming back up over `release` s; pauses shorter than `gap` s
   * keep it down. A rule, worked out again whenever the edit changes.
   * Absent: off. Defaults: 12 dB, 0.3 s, 0.8 s, 1 s. A ducked clip never
   * counts as speech for the others.
   */
  duck: z
    .object({
      amount: z.number().min(1).max(40).optional(),
      lead: z.number().min(0).max(3).optional(),
      release: z.number().min(0).max(5).optional(),
      gap: z.number().min(0).max(10).optional(),
      /** "Lock as keyframes": the curve became `volume` keyframes; the rule waits for "Restore automatic". */
      locked: z.boolean().optional(),
    })
    .optional(),
  /**
   * "Level volume": the clip plays `gain` dB louder (or quieter), on top of
   * `volume`, so that its file sounds at the standard loudness for speech
   * (-16 LUFS) whatever level it was recorded at. One constant gain measured
   * once from the whole file (`lufs`: what was measured), so every clip of the
   * same file gets the same one. Absent: off. To change how loud a levelled
   * clip is, change `volume`, not `gain`.
   */
  level: z
    .object({
      gain: z.number().min(-24).max(24),
      lufs: z.number().min(-70).max(0).optional(),
    })
    .optional(),
});

const unit = z.number().min(0).max(1);

export const ReframeSchema = z
  .object({
    /** The person followed: their box `[x1, y1, x2, y2]` (fractions of the source frame) at source time `t` (s). */
    target: z.object({ t: seconds, box: z.tuple([unit, unit, unit, unit]) }).optional(),
    /** 0 = responsive, 1 = smooth. */
    smoothness: unit.default(0.5),
    /** How close the camera frames the person: tight (zoom 1.75), medium (1.3) or wide (1). */
    framing: z.enum(["tight", "medium", "wide"]).default("medium"),
    /** Who chose `target`: absent = the person (or the assistant) picked it; "speaker" = "Who speaks" picked it. */
    by: z.enum(["speaker"]).optional(),
    /** How this clip's camera starts: "smooth" = it glides from the previous contiguous piece's framing. Absent = it starts on its person. */
    enter: z.enum(["smooth"]).optional(),
    /** The automatic choice of `target` was not clear and nobody checked it yet. */
    unsure: z.literal(true).optional(),
    /** Automatic centring: a person who fits in the frame is shown whole and centred; a taller one is framed by the head. `offset` is ignored. */
    center: z.boolean().optional(),
    /** The frame moved by hand from the default (head a third from the top), in fractions of the frame: y > 0 = down (more of what is below), x > 0 = right. The face always stays in the frame. */
    offset: z.object({ x: z.number().min(-0.5).max(0.5).default(0), y: z.number().min(-0.5).max(0.5).default(0) }).optional(),
  })
  .describe("Auto reframe settings that made the clip's x/y keyframes (video clips): the followed person, smoothness, framing");

export const ClipSchema = z
  .object({
    id,
    asset: id.describe("id of the asset this clip plays"),
    track: id.describe("id of the track (layer) this clip sits on"),
    /** When the clip starts on the timeline (s). */
    start: seconds,
    /** Where playback starts inside the source file (s). Default 0. */
    in: seconds.default(0),
    /** Where playback stops inside the source file (s). Video/audio only; alternative to `duration`. */
    out: seconds.optional(),
    /** How long the clip lasts on the timeline (s). Required for images unless `out` is given. */
    duration: z.number().positive().optional(),
    /**
     * Playback speed (video, audio and animation clips): 0.5 = slow motion at half
     * speed, 2 = twice as fast. `in`/`out` stay in source time, so the clip
     * lasts (out - in) / speed on the timeline; the sound keeps its pitch.
     * Default 1. Ignored for images and animations.
     */
    speed: z.number().min(MIN_SPEED).max(MAX_SPEED).optional().describe("Playback speed (video, audio, animations; not images): 0.5 = slow motion, 2 = twice as fast; default 1"),
    /**
     * Plays the clip backwards (video clips, picture and sound): the source
     * range [`in`, `out`] goes from `out` back to `in`, at `speed`. `in`/`out`
     * keep their meaning (the lower and upper source times), so the clip's
     * length does not change. Absent = forwards. Ignored for other clips.
     */
    reverse: z.boolean().optional().describe("Play the clip backwards (video clips): from `out` back to `in`, at `speed`; absent = forwards"),
    transform: TransformSchema.prefault({}),
    /**
     * Set by "Hide the jumps" on the Text screen: the zoom factor already
     * multiplied into `transform.scale` (so it can be taken out again by
     * dividing). Only a marker: the render and the preview ignore it.
     */
    autoZoom: z.number().gt(1).optional().describe("Zoom factor (> 1) that \"Hide the jumps\" multiplied into transform.scale; a marker only, ignored by render and preview"),
    chromaKey: ChromaKeySchema.optional(),
    audio: ClipAudioSchema.prefault({}),
    keyframes: KeyframesSchema.optional(),
    /**
     * Transition at the START of the clip. If another clip on the same track
     * ends exactly where this one starts, it is a cross dissolve centered on
     * the cut (both clips use extra footage around the cut, like Premiere);
     * otherwise the clip fades in from transparent.
     */
    transitionIn: TransitionSchema.optional(),
    /** Transition at the END of the clip (fade out to transparent, or cross dissolve into a touching next clip). */
    transitionOut: TransitionSchema.optional(),
    name: z.string().optional(),
    /**
     * Crops the clip's edges, like Premiere's Crop effect: each side is a
     * fraction of the source (0–1) taken off that edge; the rest of the
     * picture stays where it was. `feather` softens the edges (output px).
     */
    crop: z
      .object({
        left: z.number().min(0).max(1).default(0),
        top: z.number().min(0).max(1).default(0),
        right: z.number().min(0).max(1).default(0),
        bottom: z.number().min(0).max(1).default(0),
        /** Soft edge width in output px (0 = hard edge). */
        feather: z.number().min(0).max(500).default(0),
      })
      .optional()
      .describe("Crop of the clip's edges (fractions of the source) with an optional soft edge"),
    /**
     * Fills the whole frame behind the clip with the same picture, scaled to
     * cover the frame and blurred (e.g. a horizontal video in a vertical
     * edit). Drawn just under the clip, with the clip's opacity, fades and
     * dissolves. Video and image clips only.
     */
    backdrop: z
      .object({
        /** Blur strength, 0–1 (0 = sharp; 1 = strongest). */
        blur: z.number().min(0).max(1).default(0.5),
      })
      .optional()
      .describe("Blurred copy of the clip filling the frame behind it (video and image clips)"),
    /**
     * "Remove background": a person-shaped transparency mask made by a small
     * AI model (MODNet, on this computer) for every frame the clip plays (for a
     * photo: one full-size PNG with the mask as alpha), kept in
     * `.chris-cache/cutout/`; what is around the person becomes transparent
     * (the tracks below, or the backdrop, show through). Video and image clips.
     * The source file is never changed.
     */
    cutout: z.object({}).optional().describe("Remove the background around the person (AI mask, video and image clips)"),
    /**
     * Colour of the clip's picture: a built-in look, four controls (each -1
     * to 1, 0 = untouched) and a LUT file (.cube, path relative to the project
     * folder) mixed in by `lutStrength` (0 to 1, default 1). `{}`: on, nothing
     * changed. Absent: off. Applied after the chroma key and the cutout, to
     * the clip and to its backdrop; the same in the preview and the render.
     * The four controls take keyframes (`keyframes.exposure` etc.), which
     * only show while `color` is there.
     */
    color: z
      .object({
        look: z.enum(["vivid", "warm", "cool", "cinema", "bw"]).optional(),
        exposure: z.number().min(-1).max(1).optional(),
        contrast: z.number().min(-1).max(1).optional(),
        saturation: z.number().min(-1).max(1).optional(),
        temperature: z.number().min(-1).max(1).optional(),
        lut: z.string().min(1).max(500).optional(),
        lutStrength: unit.optional(),
      })
      .optional(),
    /**
     * "Auto reframe": what made the clip's position keyframes when the editor
     * followed a person (a small AI model finds the people on this computer;
     * the camera, i.e. the clip's `x`/`y` keyframes with `fit` "cover" and the
     * framing's `scale`, follows the chosen one). A record: the keyframes are
     * what plays; nothing runs again by itself because of it. Video clips only.
     * `target`: the person chosen (a box at a source time; absent: the most
     * prominent person of each shot). `smoothness` 0 (responsive) – 1 (smooth),
     * default 0.5. `framing`: "tight", "medium" (default) or "wide". Where the
     * person sits in the frame: by default the head a third from the top;
     * `offset` {x, y} moves the frame from there (fractions of the frame, y > 0
     * shows more of what is below the head; the face never leaves the frame);
     * `center` true shows a person who fits whole and centred instead.
     */
    reframe: ReframeSchema.optional(),
    /**
     * Multicam: the id of the camera set (`multicam[].id`) this clip is a shot
     * of. Set on the picture clips the automatic multicamera made (muted, each
     * playing the same instant as the sound clip under it), so a new run
     * replaces them and "Camera" can switch one to another camera of the set.
     * A marker: render and preview ignore it.
     */
    multicam: id.optional().describe("Multicam: id of the camera set (multicam[].id) this picture clip is a shot of; a marker, ignored by render and preview"),
    /** "tarja": a lower third (speaker name); animated subtitles move up while it is on screen. */
    role: z.enum(["tarja"]).optional(),
    /**
     * Id of the transcription insert this clip came from (every piece of one
     * cut video shares it): "Edit transcript" replaces them all. The Text
     * screen shows a marked file's opening and tail (the words no clip plays)
     * struck. Deleting by text the first or last words of a file whose clips
     * played all of its words also sets it (deleteTokens), so they stay struck;
     * a clip playing only part of its file is not marked.
     */
    transcript: id.optional(),
    /**
     * HyperFrames animations: this clip's values of the composition's declared
     * variables (`data-composition-variables`), by variable id. Missing ids use
     * the composition's default. Two clips of the same animation can show
     * different texts, colors, etc.
     */
    variables: z
      .record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_-]*$/), z.union([z.string(), z.number(), z.boolean()]))
      .optional()
      .describe("HyperFrames clips: values of the animation's declared variables (id → value); missing ids use the default"),
  })
  .describe("A piece of an asset placed on a track at a point in time.");

export const SubtitleStyleSchema = z
  .object({
    fontFamily: z.string().default("Inter"),
    fontSize: z.number().positive().default(64),
    bold: z.boolean().default(true),
    italic: z.boolean().default(false),
    color: hexColor.default("#FFFFFF"),
    outlineColor: hexColor.default("#000000"),
    /** Outline thickness in px (0 = none). */
    outlineWidth: z.number().min(0).default(4),
    /** Optional box behind the text, e.g. "#000000". */
    backgroundColor: hexColor.optional(),
    backgroundOpacity: z.number().min(0).max(1).default(0.6),
    /** Center X of the text block in output px. Default: frame center. */
    x: z.number().finite().optional(),
    /** BASELINE (bottom) Y of the text block in output px. Default: 80% of the frame height. */
    y: z.number().finite().optional(),
    /** Max line width in px before wrapping. Default: 85% of the frame width. */
    maxWidth: z.number().positive().optional(),
    align: z.enum(["left", "center", "right"]).default("center"),
    /**
     * Animation of subtitles that carry word timings (from a transcription),
     * rendered with HyperFrames on export and shown the same in the editor.
     * Subtitles without word timings always stay static.
     * - none: static text
     * - palavra ("Destaque", the default): words pop in, the word being said gets `highlightColor`
     * - subir ("Surgir"): words fade in from below, smoothly
     * - maquina ("Máquina de escrever"): letters typed as they are said
     * - negrito ("Negrito na fala"): the phrase shows light; each word turns bold when said
     * - karaoke ("Karaokê"): the phrase shows dimmed; words fill with `highlightColor` as they are said
     * - caixa ("Caixa na palavra"): a `boxColor` box behind the word being said
     * - foco ("Palavra em foco"): the word being said grows (`emphasisScale`) in `highlightColor`
     * - cor ("Só cor"): the phrase stands still; only the word being said turns `highlightColor`
     * - custom ("✦ <name> · AI"): made by the assistant, drawn by the code of `custom.path`
     */
    animation: z.enum(["none", "palavra", "subir", "maquina", "negrito", "karaoke", "caixa", "foco", "cor", "custom"]).default("none"),
    /**
     * A caption animation made by the assistant (used when `animation` is
     * "custom"; kept when another animation is chosen, so it can be chosen
     * again). `path`: a plain-JS file in the project's
     * `<animations>/<captions>/` folder declaring `function draw(w, u)` (see
     * src/core/caption-custom.ts); `colors`: the colors it declares (id →
     * label shown in the inspector, value); `letters`: the words are split in
     * letters (the code may type them).
     */
    custom: z
      .object({
        name: z.string().min(1).max(40),
        path: z
          .string()
          .min(1)
          .max(260)
          .refine((p) => !/^([a-z]+:|[\\/])/i.test(p) && !p.split(/[\\/]/).some((s) => s === ".." || s === "") && /\.js$/i.test(p), "a .js file inside the project folder (relative path)"),
        colors: z.record(z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,23}$/), z.object({ label: z.string().min(1).max(40), value: hexColor })).optional(),
        letters: z.boolean().optional(),
      })
      .optional()
      .describe("Custom caption animation made by the assistant (animation \"custom\"): name, file (relative to the project) with function draw(w, u), declared colors"),
    highlightColor: hexColor.default("#FC831E"),
    /** "caixa": color of the box behind the word being said. */
    boxColor: hexColor.default("#FC831E"),
    /** "negrito", "karaoke": opacity of the words not said yet (0–1). */
    dimOpacity: z.number().min(0).max(1).default(0.45),
    /** "foco": size of the word being said (1 = no change). */
    emphasisScale: z.number().min(1).max(2.5).default(1.3),
    /** Animated subtitles: words shown together (a subtitle longer than this is split). */
    wordsPerGroup: z.number().int().min(1).max(12).default(5),
    /**
     * Space added between letters, in output px (negative = tighter). Unset:
     * the animated subtitles use -0.5 px, the static ones 0.
     */
    letterSpacing: z.number().min(-20).max(100).optional(),
    /**
     * Animated subtitles: how much shows at once, re-split whenever the size or
     * the width changes. "one": the words that fit in one line (up to
     * `wordsPerGroup`); "two": up to two lines (twice as many words); "word":
     * only the word being said. Exact on screen: a phrase that would take more
     * lines (a wide font) is scaled down to fit. Static subtitles always show whole.
     */
    lines: z.enum(["one", "two", "word"]).default("one"),
    /** Show the text in capital letters (the text itself is kept as typed). */
    uppercase: z.boolean().default(false),
    /**
     * Drop shadow under the text (not drawn with a box). Unset: the animated
     * subtitles have one, the static ones do not.
     */
    shadow: z.boolean().optional(),
    /** Color of the drop shadow (`shadow`). Unset: black (#000000). */
    shadowColor: hexColor.optional().describe("Color of the caption drop shadow; default #000000"),
  })
  .describe("Look of the subtitles. Applies to every item unless an item overrides x/y.");

export const SubtitleItemSchema = z.object({
  id: id.optional(),
  /** Timeline time (s) — time in the EDITED video, not in the source. */
  start: seconds,
  end: seconds,
  text: z.string(),
  /**
   * Word timings (timeline seconds), e.g. from a transcription. Optional: the
   * animated subtitles spread the words over the item by their length otherwise.
   */
  words: z.array(z.object({ text: z.string(), start: seconds, end: seconds })).optional(),
  /** Per-item position override (output px). */
  x: z.number().finite().optional(),
  y: z.number().finite().optional(),
  /**
   * Id of the clip this caption belongs to (captions of a transcription): it
   * moves, is cut and is deleted with the clip. Without it the caption is
   * independent.
   */
  clip: id.optional(),
});

export const SubtitlesSchema = z
  .object({
    /** SRT file the items came from (informational; use `chriscut srt` to (re)import). */
    source: z.string().optional(),
    hidden: z.boolean().default(false),
    /**
     * The language the captions were translated into (BCP 47, e.g. "pt-BR";
     * the Text screen's "Translate"). Unset: the language spoken. While set, the
     * captions' words are their own (timed over each caption, not tied to the
     * transcript): correcting a word of the transcript does not change them.
     */
    language: z
      .string()
      .regex(/^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,8}){0,2}$/)
      .optional()
      .describe("Language the captions were translated into (BCP 47); unset: the language spoken"),
    style: SubtitleStyleSchema.prefault({}),
    items: z.array(SubtitleItemSchema).default([]),
  })
  .describe("Subtitles drawn above every track.");

export const RenderSettingsSchema = z
  .object({
    /** Output file, relative to the project folder. */
    output: z.string().default("out/render.mp4"),
    videoCodec: z.enum(["h264", "prores"]).default("h264"),
    /** x264 quality (lower = better). Ignored for ProRes. */
    crf: z.number().int().min(0).max(51).default(17),
    preset: z
      .enum(["ultrafast", "superfast", "veryfast", "faster", "fast", "medium", "slow", "slower"])
      .default("medium"),
    audioBitrate: z.string().default("192k"),
  })
  .describe("Final render settings.");

export const EditorSelectionSchema = z.union([
  z.object({ kind: z.literal("clip"), id: z.string() }),
  z.object({ kind: z.literal("subtitle"), index: z.number().int().min(0) }),
  z.object({ kind: z.literal("subtitles") }),
  z.object({ kind: z.literal("transition"), clipId: z.string(), side: z.enum(["in", "out"]) }),
]);

export const EditorStateSchema = z
  .object({
    /** Playhead position (s). */
    playhead: seconds.optional(),
    /** In mark (I): renders from the editor start here. */
    in: seconds.optional(),
    /** Out mark (O): renders from the editor end here. */
    out: seconds.optional(),
    /** What is selected (clip, subtitle, subtitle style or a transition). */
    selection: EditorSelectionSchema.nullable().optional(),
    /** Timeline zoom in pixels per second. Missing = fit the whole edit. */
    zoom: z.number().min(2).max(2000).optional(),
    /** Magnetic snapping in the timeline. Default true. */
    snap: z.boolean().optional(),
    /** Show the original file's frame (4K) when paused. Default true. */
    originalWhenPaused: z.boolean().optional(),
    /** Tab of the left column. */
    panel: z.enum(["library", "recursos", "musicas", "script"]).optional(),
    /** Chat column open. */
    chatOpen: z.boolean().optional(),
  })
  .describe("Editor state (playhead, marks, selection, zoom…). Does not change the video; the UI saves and follows it.");

/** A free text of the digest: cleaned (`cleanLine`) when read, cut to `max`. */
const digestText = (max: number) => z.string().transform((s) => cleanLine(s, max));
/** A list of the digest: each item cleaned, at most `n` items (more are dropped, never refused). */
const digestList = (max: number, n: number) =>
  z
    .array(z.unknown())
    .transform((a) => a.filter((x): x is string => typeof x === "string").map((x) => cleanLine(x, max)).filter(Boolean).slice(-n))
    .catch([]);
const num = z.number().finite();
const count = z.number().int().min(0);

/** What code reads from a finished edit (src/core/edit-digest.ts `editFacts`). Tolerant: a broken part makes the whole `facts` absent. */
export const EditFactsSchema = z.object({
  kind: z.enum(["talk", "footage", "animated"]),
  format: z.object({ aspect: z.string().max(10), width: num, height: num, fps: num }),
  duration: num,
  sources: z.object({ video: count, image: count, audio: count, animation: count }),
  cuts: z.object({ clips: count, perMinute: num, median: num }),
  speed: z.object({ min: num, max: num }).optional(),
  captions: z
    .object({
      count,
      animation: z.string().max(40),
      lines: z.enum(["one", "two", "word"]),
      font: digestText(80),
      size: num,
      uppercase: z.boolean(),
      color: z.string().max(20),
      highlight: z.string().max(20).optional(),
      background: z.boolean(),
      y: num.nullable(),
      language: z.string().max(20).optional(),
    })
    .nullable(),
  music: z.object({ tracks: count, share: num, volume: num, ducked: z.boolean() }).nullable(),
  narration: z.object({ clips: count, share: num }).nullable(),
  voice: z.object({ clips: count, engine: z.enum(["local", "elevenlabs"]) }).nullable(),
  framing: z
    .object({ clips: count, follow: z.enum(["person", "speaker"]), framing: z.enum(["tight", "medium", "wide"]), smoothness: num })
    .nullable(),
  zooms: z.object({ jump: count, keyframed: count }),
  animations: z.object({ clips: count, engines: z.array(z.string().max(20)).max(4), names: digestList(40, 6), lowerThirds: count }),
  overlays: z.object({ video: count, image: count }),
  effects: z.object({ chroma: count, cutout: count, backdrop: count, crop: count, dissolves: count, fades: count }),
});

/** The parts of an edit another edit can copy: the caption look, the music track (never a path), the narration voice. */
export const EditReuseSchema = z.object({
  captions: SubtitleStyleSchema.optional().catch(undefined),
  music: z.object({ name: digestText(120), source: digestText(300).optional(), credit: digestText(300).optional(), license: digestText(80).optional() }).optional().catch(undefined),
  voice: z.object({ id: z.string().max(80), name: digestText(80) }).optional().catch(undefined),
});

/**
 * The edit digest (`digest`): what ChrisCut learned about this video (what it is, its look and
 * rhythm, what was asked). Written by the editor at each final render (and, provisionally, when
 * an assistant build ends), not by the person. Owned by the server like `editor` is owned by the
 * screen: never part of an undo, never overwritten by a save. Safe to delete.
 */
export const EditDigestSchema = z
  .object({
    v: z.literal(1),
    id: z.string().regex(/^e[a-z0-9]{8}$/),
    key: z.string().max(40),
    first: num,
    at: num,
    rendered: num,
    renders: count,
    off: z.literal(true).optional(),
    title: digestText(80).optional(),
    kind: z.enum(["talk", "footage", "animated"]).optional(),
    facts: EditFactsSchema.optional().catch(undefined),
    reuse: EditReuseSchema.optional().catch(undefined),
    summary: digestText(400).optional(),
    line: digestText(120).optional(),
    style: digestList(140, 6).optional(),
    asked: digestList(140, 8).optional(),
    changes: z
      .array(z.unknown())
      .transform((a) =>
        a
          .filter((x): x is { at: number; text: string } => !!x && typeof x === "object" && typeof (x as { at?: unknown }).at === "number" && typeof (x as { text?: unknown }).text === "string")
          .map((x) => ({ at: x.at, text: cleanLine(x.text, 160) }))
          .slice(-8),
      )
      .catch([])
      .optional(),
    by: z.enum(["assistant", "facts"]).optional(),
    lang: z.string().max(20).optional(),
  })
  .describe("The edit digest: a record of this video written by the editor (at each final render). Not meant to be edited by hand; safe to delete.");

export const MulticamSchema = z
  .object({
    id,
    /** The asset whose sound is the conversation's (a camera or a sound file): its clips are the base, every offset is on its clock. */
    sound: id,
    /** The asset whose transcript says who speaks (absent: `sound`). */
    who: id.optional(),
    /** The track the shots are on. */
    track: id.optional(),
    cameras: z
      .array(
        z.object({
          asset: id,
          /** Where this file's first instant falls on the clock of `sound` (s; negative: it started before). */
          offset: z.number().finite(),
          /** Seconds this file's clock gains on `sound`'s per second (two recorders drift apart); absent: none. */
          drift: z.number().min(-0.01).max(0.01).optional(),
          /** The person this camera shows: a speaker id of `who`'s transcript ("speaker_0"). */
          shows: z.string().min(1).max(80).optional(),
          /** The wide shot: everyone is in it. */
          wide: z.boolean().optional(),
        }),
      )
      .min(1)
      .max(16),
  })
  .describe(
    "Multicam: a set of cameras that recorded the same conversation, lined up by their sound, and which person each one shows. A record of what the automatic multicamera measured and was told; the clips marked `multicam` are what plays.",
  );

const ProjectObject = z.object({
  $schema: z.string().optional(),
  version: z
    .union([z.string().regex(DOC_VERSION_PATTERN), z.literal(1)])
    .default(DOC_VERSION)
    .describe(`Version of the file format (${DOC_VERSION} in this app). A newer file needs a newer ChrisCut; \`1\` is the legacy form of 0.0.1.`),
  name: z.string().optional(),
  format: FormatSchema.prefault({}),
  /** Total length (s). Default: end of the last clip / subtitle. */
  duration: z.number().positive().optional(),
  assets: z.array(AssetSchema).default([]),
  tracks: z.array(TrackSchema).default([]),
  clips: z.array(ClipSchema).default([]),
  subtitles: SubtitlesSchema.prefault({}),
  render: RenderSettingsSchema.prefault({}),
  /** Multicam camera sets (see MulticamSchema). */
  multicam: z.array(MulticamSchema).max(32).optional(),
  editor: EditorStateSchema.optional(),
  /** The edit digest (written by the editor; a broken one never stops the project from opening). */
  digest: EditDigestSchema.optional().catch(undefined),
});

export const ProjectSchema = ProjectObject.superRefine((p, ctx) => {
  const dupes = (ids: string[], path: string) => {
    const seen = new Set<string>();
    ids.forEach((v, i) => {
      if (seen.has(v)) ctx.addIssue({ code: "custom", path: [path, i, "id"], message: `duplicate id "${v}"` });
      seen.add(v);
    });
  };
  dupes(p.assets.map((a) => a.id), "assets");
  dupes(p.tracks.map((t) => t.id), "tracks");
  dupes(p.clips.map((c) => c.id), "clips");

  const assets = new Map(p.assets.map((a) => [a.id, a]));
  const tracks = new Set(p.tracks.map((t) => t.id));

  p.clips.forEach((c, i) => {
    const asset = assets.get(c.asset);
    if (!asset) {
      ctx.addIssue({ code: "custom", path: ["clips", i, "asset"], message: `unknown asset "${c.asset}"` });
    }
    if (!tracks.has(c.track)) {
      ctx.addIssue({ code: "custom", path: ["clips", i, "track"], message: `unknown track "${c.track}"` });
    }
    if (c.out !== undefined && c.out <= c.in) {
      ctx.addIssue({ code: "custom", path: ["clips", i, "out"], message: "`out` must be greater than `in`" });
    }
    if (c.out !== undefined && c.duration !== undefined) {
      ctx.addIssue({ code: "custom", path: ["clips", i], message: "give either `out` or `duration`, not both" });
    }
    if (asset?.type === "image" && c.duration === undefined && c.out === undefined) {
      ctx.addIssue({ code: "custom", path: ["clips", i, "duration"], message: "image clips need a `duration`" });
    }
    if (c.keyframes) {
      for (const prop of KEYFRAME_PROPS) {
        const list = c.keyframes[prop];
        list?.forEach((k, j) => {
          if (j > 0 && k.t <= list[j - 1].t) {
            ctx.addIssue({ code: "custom", path: ["clips", i, "keyframes", prop, j, "t"], message: "keyframe times must increase" });
          }
          if (prop === "opacity" && (k.v < 0 || k.v > 1)) {
            ctx.addIssue({ code: "custom", path: ["clips", i, "keyframes", prop, j, "v"], message: "opacity must be between 0 and 1" });
          }
          if (prop === "volume" && (k.v < 0 || k.v > 4)) {
            ctx.addIssue({ code: "custom", path: ["clips", i, "keyframes", prop, j, "v"], message: "volume must be between 0 and 4" });
          }
          if (prop === "scale" && (k.v <= 0 || k.v > 50)) {
            ctx.addIssue({ code: "custom", path: ["clips", i, "keyframes", prop, j, "v"], message: "scale must be > 0 and <= 50" });
          }
        });
      }
    }
    if (asset?.type === "audio" && c.chromaKey) {
      ctx.addIssue({ code: "custom", path: ["clips", i, "chromaKey"], message: "audio clips cannot have a chroma key" });
    }
    if (asset && asset.type !== "video" && asset.type !== "image" && c.cutout) {
      ctx.addIssue({ code: "custom", path: ["clips", i, "cutout"], message: "only video and image clips can remove their background" });
    }
    if (asset && asset.type !== "video" && c.reframe) {
      ctx.addIssue({ code: "custom", path: ["clips", i, "reframe"], message: "only video clips can be reframed automatically" });
    }
    if (c.variables && asset && !isAnimationAsset(asset)) {
      ctx.addIssue({ code: "custom", path: ["clips", i, "variables"], message: "only animation clips have variables" });
    }
  });

  p.subtitles.items.forEach((s, i) => {
    if (s.end <= s.start) {
      ctx.addIssue({ code: "custom", path: ["subtitles", "items", i, "end"], message: "`end` must be greater than `start`" });
    }
  });
});

/** A project as written by a person or agent (defaults may be missing). */
export type ProjectInput = z.input<typeof ProjectSchema>;
/** A validated project with every default filled in. */
export type Project = z.output<typeof ProjectSchema>;
export type Asset = Project["assets"][number];

/** An animation clip's asset (HyperFrames or Remotion): rendered to a video with transparency, drawn live in the preview. */
export const isAnimationAsset = (a: { type: string } | undefined | null): boolean => a?.type === "hyperframes" || a?.type === "remotion";
export type Track = Project["tracks"][number];
export type Clip = Project["clips"][number];
export type Transform = Clip["transform"];
export type ChromaKey = NonNullable<Clip["chromaKey"]>;
export type Keyframe = z.output<typeof KeyframeSchema>;
export type Keyframes = NonNullable<Clip["keyframes"]>;
export type Transition = NonNullable<Clip["transitionIn"]>;
export type Reframe = NonNullable<Clip["reframe"]>;
export type MulticamSet = NonNullable<Project["multicam"]>[number];
export type MulticamCamera = MulticamSet["cameras"][number];
export type Ease = Keyframe["ease"];
export type Subtitles = Project["subtitles"];
export type SubtitleItem = Subtitles["items"][number];
export type SubtitleStyle = Subtitles["style"];
export type EditorState = NonNullable<Project["editor"]>;
export type EditorSelection = z.output<typeof EditorSelectionSchema>;
export type EditDigest = z.output<typeof EditDigestSchema>;
export type EditFacts = z.output<typeof EditFactsSchema>;

export class ProjectValidationError extends Error {
  constructor(public readonly issues: { path: string; message: string }[]) {
    super("Invalid project:\n" + issues.map((i) => `  - ${i.path || "(root)"}: ${i.message}`).join("\n"));
    this.name = "ProjectValidationError";
  }
}

/** Validates and fills defaults. Throws ProjectValidationError with readable paths. */
export function parseProject(data: unknown): Project {
  const r = ProjectSchema.safeParse(upgradeDoc(data));
  if (!r.success) {
    throw new ProjectValidationError(
      r.error.issues.map((i) => ({ path: i.path.map(String).join("."), message: i.message })),
    );
  }
  // Written back in this app's version: a file it saved may hold what this version added.
  return { ...r.data, version: DOC_VERSION };
}

/** JSON Schema of the project file (.chris), for agents and editors. */
export function projectJsonSchema(): unknown {
  return z.toJSONSchema(ProjectObject, { io: "input", unrepresentable: "any" });
}

/** Output frame size, filling width/height defaults from the aspect ratio. */
export function frameSize(p: Pick<Project, "format">): { width: number; height: number } {
  const def = ASPECT_SIZES[p.format.aspect];
  return { width: p.format.width ?? def.width, height: p.format.height ?? def.height };
}

/** Resolves a key color (preset name or hex) to "#RRGGBB". */
export function resolveKeyColor(color: string): string {
  return (CHROMA_PRESETS as Record<string, string>)[color] ?? color.toUpperCase();
}

/** Playback speed of a clip (1 when not set). Callers that know the asset ignore it for images (`speedApplies`). */
export function clipSpeed(c: Pick<Clip, "speed">): number {
  return c.speed && c.speed > 0 ? c.speed : 1;
}

/** Speed changes video, audio and animation clips (HyperFrames, Remotion: picture and sound); images have no time. */
export function speedApplies(type: Asset["type"] | undefined): boolean {
  return type !== undefined && type !== "image";
}

/** Reverse plays video clips backwards (picture and sound); images, audio and animations ignore it. */
export function reverseApplies(type: Asset["type"] | undefined): boolean {
  return type === "video";
}

/** True when the clip plays backwards (`reverse` on a video clip). */
export function clipReversed(c: Pick<Clip, "reverse">, type: Asset["type"] | undefined): boolean {
  return !!c.reverse && reverseApplies(type);
}

/**
 * Timeline length of a clip: `duration`, else (out - in) / speed, else the
 * rest of the source / speed. `speed`: the clip's effective speed (pass 1 for
 * an image or an animation; default: the clip's own).
 */
export function clipDuration(c: Clip, sourceDuration?: number, speed = clipSpeed(c)): number {
  if (c.duration !== undefined) return c.duration;
  const sp = speed;
  if (c.out !== undefined) return (c.out - c.in) / sp;
  if (sourceDuration !== undefined) return Math.max(0, sourceDuration - c.in) / sp;
  throw new Error(`clip "${c.id}": cannot know its duration (no out/duration and unknown source length)`);
}
