/**
 * Everything the editor can do, for the assistant: one list, told in every
 * prompt with what is actually available on this machine (src/server/capabilities.ts
 * adds the live state and gives it to the chat).
 *
 * Each capability says what it is for, HOW it is used (the project file's
 * fields and the `editor` tools, with the manual section and the skill to
 * read) and the ways to have it: what each way needs (nothing, an ElevenLabs
 * key, a downloaded model, a program that ships with the app, an installed
 * engine, the desktop app, a signed-in assistant) and what it costs.
 *
 * Keep it true and complete: test/capabilities.test.ts fails when a field of
 * the project schema or a tool of the `editor` server is named by no
 * capability here (or by its ignore list), and when a capability names a
 * field, a tool or a manual section that does not exist. A new feature adds
 * its fields and tools to an entry, or gets an entry of its own.
 *
 * Pure: no Node imports (the interface may show the same list).
 */

/** Something a way of using a capability depends on, checked on this machine by the server. */
export type Requirement = "elevenlabs" | "whisperModel" | "whisperBinary" | "deepFilter" | "modnet" | "reframeModel" | "faceModel" | "footageModel" | "meaningModel" | "screenTextModel" | "remotion" | "desktop" | "claude" | "googleDrive";

export interface RequirementInfo {
  kind: "key" | "model" | "bundled" | "engine" | "desktop" | "assistant" | "account";
  /** What is missing and where the person gets it, as told to the assistant ("needs: …"). */
  needs: string;
}

export const REQUIREMENTS: Record<Requirement, RequirementInfo> = {
  elevenlabs: { kind: "key", needs: "an ElevenLabs key (the person adds one in Settings › Transcription)" },
  whisperModel: { kind: "model", needs: "the local Whisper model (large-v3-turbo, about 550 MB: the person downloads it in Settings › Transcription)" },
  whisperBinary: { kind: "bundled", needs: "the whisper-cli program (it ships with the installers; this copy of the app does not have it)" },
  deepFilter: { kind: "bundled", needs: "the deep-filter program (it ships with the installers; this copy of the app does not have it)" },
  modnet: { kind: "bundled", needs: "the MODNet model (it ships with the app; this copy does not have it)" },
  reframeModel: { kind: "model", needs: "the auto reframe model (YOLOX-s, about 36 MB: the person downloads it in Settings › Performance, or from the Auto reframe window)" },
  faceModel: { kind: "model", needs: "the face model (MediaPipe Face Landmarker, about 5 MB: the person downloads it in Settings › Performance, or from the Auto reframe window when choosing \"Who speaks\")" },
  footageModel: { kind: "model", needs: "the footage search model (SigLIP 2, about 750 MB: the person downloads it in Settings, or at the first search)" },
  meaningModel: { kind: "model", needs: "the speech meaning model (gte-multilingual-base, about 345 MB: the person downloads it in Settings › Performance, or from the search field)" },
  screenTextModel: { kind: "model", needs: "the model that reads the text on screen (PP-OCRv6 small, about 31 MB: the person downloads it in Settings › Performance, or from the search field)" },
  remotion: { kind: "engine", needs: "Remotion installed (Settings › Remotion animations)" },
  desktop: { kind: "desktop", needs: "the desktop app (this session runs in a browser)" },
  claude: { kind: "assistant", needs: "Claude Code signed in (Settings › AI assistants)" },
  googleDrive: { kind: "account", needs: "a Google account connected (Settings › Google Drive)" },
};

/** One way of having a capability: ready when every requirement is met. */
export interface CapabilityWay {
  /** Named when a capability has more than one way ("ElevenLabs", "local"). */
  name?: string;
  /** All of them are needed; empty: nothing. */
  needs: Requirement[];
  /** "instant", "local, slow (…)" or "credits (…)", with a figure when the code or the docs give one. */
  cost: string;
}

export interface CapabilityHow {
  /** Paths in the project file (`clips[].cutout`, `subtitles.style.animation`). */
  fields?: string[];
  /** Tools of the `editor` server (the model calls them as mcp__editor__<name>). */
  tools?: string[];
  /** Sections of the manual (docs/PROJECT-FORMAT.md, appended to the prompt) to read: the heading's name. */
  manual?: string[];
  /** The Agent Skill to read first (read_skill). */
  skill?: string;
  /** What the lists above do not say: the order of the tools, what the person must do, a limit. */
  note?: string;
}

/** A part of a capability that needs more than the capability itself. */
export interface CapabilityExtra {
  what: string;
  needs: Requirement[];
}

export interface Capability {
  id: string;
  title: string;
  /** What it is for and when to use it. */
  what: string;
  how: CapabilityHow;
  /** Ready when any of them is. */
  ways: CapabilityWay[];
  /** Parts that need something more (the rest works without it). */
  extras?: CapabilityExtra[];
  /** An animation engine the person installs: the capability is invisible until it is enabled. */
  engine?: "remotion";
  /**
   * Its tools come from a ChatExtension (chat-extensions.ts) rather than the chat's own list:
   * the capability is told only when they are registered in this build.
   */
  extension?: boolean;
}

/** `prefix.{a,b}` → `["prefix.a", "prefix.b"]`. */
const f = (prefix: string, ...keys: string[]): string[] => keys.map((k) => `${prefix}.${k}`);
const instant: CapabilityWay[] = [{ needs: [], cost: "instant" }];

export const CAPABILITIES: Capability[] = [
  {
    id: "timeline",
    title: "Cuts, order and layers",
    what: "The edit itself: which piece of which file plays when, on which layer. Cut, trim, split, reorder, stack, hide or mute a layer, change the frame format (9:16, 16:9, 1:1, 4:5 or a custom size).",
    how: {
      tools: ["get_project", "patch_project", "update_project"],
      fields: ["name", "duration", ...f("format", "aspect", "width", "height", "fps", "background"), ...f("tracks[]", "id", "name", "hidden", "muted", "locked"), ...f("clips[]", "id", "asset", "track", "start", "in", "out", "duration", "name")],
      manual: ["format", "tracks", "clips"],
      note: "every change is validated, shows at once and is one Ctrl+Z",
    },
    ways: instant,
  },
  {
    id: "shift",
    title: "Move everything from a point on",
    what: "Open room or close a gap: everything from a time on moves together, on every track or chosen ones, captions and words included.",
    how: {
      tools: ["shift_timeline"],
      note: "never move clips or captions one by one for this",
    },
    ways: instant,
    extension: true,
  },
  {
    id: "media",
    title: "Media files",
    what: "Bring video, image and audio files of the computer into the project (the file stays where it is; the project points at it).",
    how: { tools: ["import_media"], fields: f("assets[]", "id", "type", "path", "name"), manual: ["assets"] },
    ways: instant,
  },
  {
    id: "speed",
    title: "Speed",
    what: "Slow motion and fast forward of a clip (0.1× to 10×), the sound keeping its pitch.",
    how: { fields: ["clips[].speed"], manual: ["clips"] },
    ways: instant,
  },
  {
    id: "reverse",
    title: "Reverse",
    what: "Play a video clip backwards, picture and sound, at its speed.",
    how: { fields: ["clips[].reverse"], manual: ["clips"] },
    ways: [{ needs: [], cost: "local; the preview prepares a reversed copy in the background" }],
  },
  {
    id: "freeze",
    title: "Freeze frame",
    what: "Hold a video frame as a still (3 s by default): the clip is cut there, the still (an image clip from the original file) goes in the cut and everything after moves later, on every track.",
    how: {
      skill: "chriscut-framing",
      tools: ["freeze_frame"],
      note: "video clips only, not on a locked track; one undo step; the person uses Shift + F or the clip's menu",
    },
    ways: [{ needs: [], cost: "local, a second or two (one frame rendered from the original file)" }],
    extension: true,
  },
  {
    id: "framing",
    title: "Position, size, rotation and flip",
    what: "Where and how big a clip sits in the frame: fill a vertical frame with a horizontal video (fit \"cover\"), zoom in, picture in picture, place a logo, rotate, make it translucent, mirror it (flip).",
    how: { skill: "chriscut-framing", fields: f("clips[].transform", "x", "y", "fit", "scale", "rotation", "opacity", "flipH", "flipV"), manual: ["transform"] },
    ways: instant,
  },
  {
    id: "crop",
    title: "Crop",
    what: "Take off the edges of a clip (fractions of the source), with an optional soft edge.",
    how: { skill: "chriscut-framing", fields: ["clips[].crop"], manual: ["crop"] },
    ways: instant,
  },
  {
    id: "backdrop",
    title: "Blurred backdrop",
    what: "Fill the frame behind a clip with its own picture, blurred: the usual background for a horizontal video in a vertical edit.",
    how: { skill: "chriscut-framing", fields: ["clips[].backdrop"], manual: ["backdrop"] },
    ways: instant,
  },
  {
    id: "keyframes",
    title: "Keyframes",
    what: "Animate a clip over time: zoom-ins, pans, rotation, fades, volume rides, a moving crop.",
    how: { skill: "chriscut-framing", fields: f("clips[].keyframes", "x", "y", "scale", "rotation", "opacity", "volume", "cropLeft", "cropTop", "cropRight", "cropBottom", "exposure", "contrast", "saturation", "temperature"), manual: ["keyframes"] },
    ways: instant,
  },
  {
    id: "dissolve",
    title: "Dissolves",
    what: "Cross dissolve between two clips that touch, or a fade from/to transparent at a clip's edge.",
    how: { fields: ["clips[].transitionIn", "clips[].transitionOut"], manual: ["transitionIn"] },
    ways: instant,
  },
  {
    id: "chroma",
    title: "Chroma key",
    what: "Remove a solid background colour (green, blue, magenta or any colour) from a clip; it is also how the chroma-key transitions of the resources work.",
    how: { fields: ["clips[].chromaKey"], manual: ["chromaKey"] },
    ways: instant,
  },
  {
    id: "color",
    title: "Colour",
    what: "The colour of a clip's picture: a look (vivid, warm, cool, cinema, black and white), exposure, contrast, saturation, temperature and a LUT file (.cube). The four controls can change over time (keyframes).",
    how: {
      fields: ["clips[].color"],
      manual: ["color"],
      note: "small corrections (0.1 to 0.3), checked with screenshot; the same settings on every clip of the same file; a LUT is the person's own file, never an invented path; a colour that changes while the clip plays (to black and white, warmer, brighter): keyframes.exposure / contrast / saturation / temperature on a clip that has `color`",
    },
    ways: instant,
  },
  {
    id: "cutout",
    title: "Remove background",
    what: "Remove what is around the people in a video or photo without a green screen (an AI mask made on this computer): the layers below, or the clip's own blurred backdrop, show through.",
    how: { skill: "chriscut-framing", fields: ["clips[].cutout"], manual: ["cutout"], note: "set `cutout: {}` on the clip; the mask is made by itself" },
    ways: [{ needs: ["modnet"], cost: "local, slow (a mask per clip range, made in the background; the preview shows the clip as it is until then and an export waits for it)" }],
  },
  {
    id: "reframe",
    title: "Auto reframe",
    what: "The camera follows a person, e.g. a horizontal video in a vertical edit: a detector finds the people on this computer and the path is written as ordinary x/y keyframes on the clip.",
    how: {
      skill: "chriscut-framing",
      fields: ["clips[].reframe"],
      tools: ["reframe_people", "auto_reframe"],
      manual: ["reframe"],
      note: "reframe_people shows the people of a frame, numbered, to choose who to follow (spread: several frames at once, with how much each mouth moves); auto_reframe runs the analysis with that person's target and writes the keyframes (writing `reframe` by hand runs nothing: it only records the settings); a new target for a clip already analysed is instant. Where the person sits in the frame: by default the head a third from the top; auto_reframe center true shows a person who fits whole and centred (reframe.center), offset {x, y} moves the frame by hand in fractions of the frame, y above 0 = more of what is below the head (reframe.offset); the face never leaves the frame. One clip follows one person: with two or more people speaking in turns use auto_reframe with follow \"speaker\" (Who speaks), which cuts the clip at every change of speaker by itself (reframe.by \"speaker\", reframe.enter \"smooth\" for a glide, reframe.unsure on a piece whose speaker was not clear: check those). Always look at the `check` times it returns with screenshot before saying it is done. The person can do the same from the clip's menu (Auto reframe…). Without the model, frame by hand: transform.fit \"cover\", transform.scale and x/y keyframes, checked with screenshot",
    },
    ways: [{ needs: ["reframeModel"], cost: "local, slow (the clip's frames are analysed once, then cached)" }],
    extras: [{ what: "Who speaks (auto_reframe follow \"speaker\": the clip cut at every change of speaker, read from the mouths)", needs: ["faceModel"] }],
  },
  {
    id: "multicam",
    title: "Multicam (a conversation recorded by several cameras)",
    what: "A podcast or an interview recorded by two or more cameras at the same time, each a file: the files are lined up in time by their sound and the picture follows who speaks (a cut at each change of speaker, the wide shot for overlaps, quick exchanges and silences), over ONE sound that is never cut.",
    how: {
      skill: "chriscut-framing",
      fields: ["multicam", "clips[].multicam"],
      tools: ["multicam", "switch_camera"],
      manual: ["multicam"],
      note: "multicam with apply false first (where each file starts, `sure`, who speaks, which camera shows whom), then with `cameras`. The cuts need a transcript WITH speakers of one of the files (an online transcription); without one the files are only lined up and stacked. Cut the talk by text first, or run it again afterwards. Writing `multicam` by hand runs nothing",
    },
    ways: [{ needs: [], cost: "instant to a few seconds per file (the sound of each file is read once)" }],
    extras: [{ what: "the proposal of which camera shows whom (read from the mouths seen in a few seconds of each camera)", needs: ["reframeModel", "faceModel"] }],
  },
  {
    id: "volume",
    title: "Volume and sound fades",
    what: "A clip's volume, mute, and fade in/out of its sound.",
    how: { skill: "chriscut-audio", fields: f("clips[].audio", "volume", "muted", "fadeIn", "fadeOut"), manual: ["audio"] },
    ways: instant,
  },
  {
    id: "voice",
    title: "Improve voice",
    what: "Take background noise and room echo out of the speech of a clip (a cleaned copy plays; the file is never changed).",
    how: { skill: "chriscut-audio", fields: ["clips[].audio.voice"], manual: ["audio"], note: "`voice: { engine: \"local\" }` or `{ engine: \"elevenlabs\" }`; the copy is made by itself" },
    ways: [
      { name: "local (DeepFilterNet)", needs: ["deepFilter"], cost: "local, slow (a cleaned copy per clip, made in the background)" },
      { name: "ElevenLabs Voice Isolator", needs: ["elevenlabs"], cost: "credits (by the minute of sound sent)" },
    ],
  },
  {
    id: "ducking",
    title: "Automatic ducking",
    what: "Background music goes down by itself while someone speaks in the other clips (speech from the transcripts, a narration included, else from a voice detector) and comes back in the pauses.",
    how: { skill: "chriscut-audio", fields: ["clips[].audio.duck"], manual: ["audio"], note: "`duck: {}` on the music clip; music placed with use_music already has it" },
    ways: instant,
  },
  {
    id: "subtitles",
    title: "Subtitles",
    what: "Text over the video with times: captions of the speech (with each word's timing for the animated styles), titles, key-word captions.",
    how: { fields: [...f("subtitles", "hidden", "source"), ...f("subtitles.items[]", "id", "start", "end", "text", "words", "x", "y", "clip")], manual: ["subtitles"], skill: "chriscut-subtitles" },
    ways: instant,
  },
  {
    id: "captionStyle",
    title: "Caption look and animation",
    what: "How every caption looks and moves: font, size, colours, outline, box, shadow, capitals, position; the word-by-word animations (highlight, rise, typewriter, bold, karaoke, box, focus, colour); one line, two lines or one word at a time; and an animation of your own when none fits.",
    how: {
      tools: ["set_caption_animation"],
      fields: f(
        "subtitles.style",
        ...["animation", "lines", "wordsPerGroup", "fontFamily", "fontSize", "bold", "italic", "uppercase", "color", "highlightColor", "outlineColor", "outlineWidth", "backgroundColor", "backgroundOpacity"],
        ...["boxColor", "dimOpacity", "emphasisScale", "letterSpacing", "shadow", "shadowColor", "align", "x", "y", "maxWidth", "custom"],
      ),
      manual: ["subtitles"],
      skill: "chriscut-subtitles",
    },
    ways: instant,
  },
  {
    id: "captionTranslation",
    title: "Translated captions",
    what: "Captions in another language than the one spoken (you translate; each caption keeps its times).",
    how: { fields: ["subtitles.language"], manual: ["subtitles"], skill: "chriscut-subtitles" },
    ways: instant,
  },
  {
    id: "transcription",
    title: "Transcription and suggested cuts",
    what: "The words of a video or audio file with the time of each one, and suggested cuts (mistakes, repeated takes, fillers, sounds, off-topic). The base of captions, of editing by text and of finding what was said.",
    how: {
      tools: ["transcribe_video", "read_transcript", "apply_transcript_cuts"],
      manual: ["assets"],
      note: "runs in the background with the engine set in Settings (or the other one when only that one is ready); the cut suggestions are made by Claude Code after the transcript, whichever assistant you are; apply_transcript_cuts inserts a file that is not on the timeline yet, already cut, after the person agrees",
    },
    ways: [
      { name: "ElevenLabs", needs: ["elevenlabs"], cost: "credits (by the length of the audio)" },
      { name: "local Whisper", needs: ["whisperBinary", "whisperModel"], cost: "local, slow (offline and free)" },
    ],
    extras: [{ what: "the suggested cuts (the transcript comes without them)", needs: ["claude"] }],
  },
  {
    id: "script",
    title: "Edit by text (the script)",
    what: "The words spoken in the edit, in timeline order: cut the video by cutting words (fillers, repetitions, a sentence, down to a target length), bring them back, fix what the captions say, hide the jump cuts with a slight zoom.",
    how: {
      tools: ["get_script", "cut_script_ranges", "restore_script_ranges", "correct_script_words", "cut_time_ranges"],
      fields: ["assets[].transcriptEdits", "assets[].speakers", "clips[].transcript", "clips[].autoZoom"],
      manual: ["assets", "clips"],
      skill: "chriscut-subtitles",
      note: "needs the files on the timeline to be transcribed (or narrated); ask before cutting; every cut lands where the sound is quietest near it and is faded by itself (cut_time_ranges: a clip with no transcript, by time); an ElevenLabs transcript says who speaks: get_script marks each change of person with «Name», and `assets[].speakers` (speaker id → name) names them",
    },
    ways: instant,
  },
  {
    id: "animations",
    title: "Animations (HyperFrames)",
    what: "Motion graphics as blocks on the timeline with a transparent background: lower thirds with names, titles, callouts, charts and numbers, end cards, logo stings, transitions; written in HTML + GSAP, with ready-made blocks and bundled libraries (three.js, Matter.js, cannon-es, D3); texts that change per clip are variables.",
    how: {
      tools: ["add_hyperframes", "hyperframes_status", "list_animation_libs", "add_animation_libs", "list_skills", "read_skill"],
      fields: ["clips[].variables", "clips[].role"],
      manual: ["assets", "clips"],
      skill: "chriscut-hyperframes",
      note: "write the composition with the `hyperframes` CLI, then add_hyperframes; `role: \"tarja\"` marks a name lower third",
    },
    ways: [{ needs: [], cost: "local, slow (the editor renders each animation to video in the background; the preview plays it live meanwhile)" }],
  },
  {
    id: "remotion",
    title: "Animations (Remotion)",
    what: "Animations written as React components (Remotion): for work that starts from React code, typed props or data-driven variants.",
    how: { tools: ["add_hyperframes"], skill: "chriscut-remotion", note: "a folder with remotion.chris.json; add_hyperframes puts it on the timeline too" },
    ways: [{ needs: ["remotion"], cost: "local, slow (rendered to video in the background)" }],
    engine: "remotion",
  },
  {
    id: "music",
    title: "Music from the free catalog",
    what: "Find background music by mood, genre or words in free catalogs (Openverse, incompetech) and place it under the edit at 30 % with ducking and a fade out; the licence and the credit line stay with the file.",
    how: { skill: "chriscut-audio", tools: ["search_music", "use_music"], fields: f("assets[]", "credit", "license", "source"), manual: ["assets"], note: "with CC BY music, remind the person of the credit" },
    ways: [{ needs: [], cost: "instant (needs the internet; the track is downloaded into the resources folder)" }],
  },
  {
    id: "soundEffects",
    title: "Sound effects (free catalog, or made to order)",
    what: "A whoosh on a transition, a pop when a text appears, a click, a riser before a reveal, applause: found in a free catalog (Openverse, mostly Freesound) or made from a description, and placed at a time on an \"Effects\" track at 70 %.",
    how: {
      skill: "chriscut-audio",
      tools: ["search_sound_effects", "use_sound_effect", "estimate_sounds", "generate_sound_effect"],
      note: "the free catalog first when it fits; before generating, propose the list of effects with the time of each and the estimated total (estimate_sounds) and wait for the person to agree",
    },
    ways: [
      { name: "free catalog", needs: [], cost: "instant (needs the internet; the sound is downloaded into the resources folder; each has its license)" },
      { name: "ElevenLabs", needs: ["elevenlabs"], cost: "credits (an estimate: about 40 a second, or about 200 when the length is left to ElevenLabs; the same request is never paid twice)" },
    ],
    extension: true,
  },
  {
    id: "madeMusic",
    title: "Music made to order",
    what: "A piece of music composed from a description (style, mood, instruments, tempo) at the length of the edit, instrumental unless asked otherwise, placed under the edit like catalog music (30 %, ducking, fade out). For when no catalog track fits; the free catalog is the first choice.",
    how: {
      skill: "chriscut-audio",
      tools: ["generate_music"],
      note: "estimate_sounds gives the cost first; say the style, the length and the cost, offer search_music as the free alternative, and generate only after the person agreed; the free ElevenLabs plan may not include music nor commercial use",
    },
    ways: [{ needs: ["elevenlabs"], cost: "credits (an estimate: about 25 a second of music, the costliest thing here; the same request is never paid twice)" }],
    extension: true,
  },
  {
    id: "resources",
    title: "Resources (transitions, logos, stings, music, sound effects)",
    what: "The person's own reusable media, shared between projects: chroma-key transitions over a cut, the logo in a corner, an intro or outro sting, music and sound effects already downloaded or made; each is placed with sensible defaults.",
    how: { tools: ["list_recursos", "use_recurso"] },
    ways: instant,
  },
  {
    id: "look",
    title: "See the edit",
    what: "A picture of the final video at an instant (a time, a frame, a spoken phrase or the person's playhead), to check framing, captions, animations and keys instead of guessing.",
    how: { tools: ["screenshot"] },
    ways: [{ needs: [], cost: "local (one draft frame is rendered)" }],
    extras: [{ what: "the editor's window in the picture (interface: true)", needs: ["desktop"] }],
  },
  {
    id: "render",
    title: "Render",
    what: "Export the edit, or a range of it, to a video file: a quick draft to watch, or the final quality.",
    how: { tools: ["render_video"], fields: f("render", "output", "videoCodec", "crf", "preset", "audioBitrate"), manual: ["render"], note: "final quality only when the person asks" },
    ways: [{ needs: [], cost: "local, slow (in the background; a draft is fast, made from the preview copies)" }],
  },
  {
    id: "renderShare",
    title: "A render's state and its link",
    what: "When a render ended and where its file is; and the finished video in the person's own Google Drive, with a link that opens on their phone.",
    how: { tools: ["render_status", "send_render_to_drive"], note: "send only when asked; nothing is shared" },
    ways: [{ needs: [], cost: "instant (a call waits at most 50 s: call again while it runs)" }],
    extras: [{ what: "the Drive link", needs: ["googleDrive"] }],
    extension: true,
  },
  {
    id: "screen",
    title: "The person's screen",
    what: "Show the person something: move their playhead, select a clip or a subtitle, set the in/out marks, zoom the timeline. The open editor follows the project file at once.",
    how: { fields: f("editor", "playhead", "in", "out", "selection", "zoom", "snap", "originalWhenPaused", "panel", "chatOpen"), manual: ["editor"] },
    ways: instant,
  },
  {
    id: "narration",
    title: "Narration on the timeline (text to speech)",
    what: "A text you write, spoken by a synthetic voice, as an audio clip on the timeline with the exact time of every word: voice-over for b-roll, an intro, a missing line. It gets a transcript, so captions and the script work on it like on a recording.",
    how: {
      skill: "chriscut-audio",
      tools: ["estimate_narration", "generate_narration"],
      note: "the voices are those of list_voices (voice_sample plays one for the person, free); estimate before generating a long text, and generate the text the person agreed to; the voice-over INSIDE an animation is narrate, not this",
    },
    ways: [{ needs: ["elevenlabs"], cost: "credits (about one per character, half with the fast model; the same text with the same voice is never paid twice)" }],
    extension: true,
  },
  {
    id: "animationNarration",
    title: "Narration of an animation (text to speech)",
    what: "The voice-over of an animation: a text spoken by a synthetic voice, saved inside the animation's folder with the time of every word, so the animation is timed on the voice. Also where the voices are listed and a voice's sample is played for the person.",
    how: {
      tools: ["list_voices", "voice_sample", "narrate"],
      skill: "chriscut-hyperframes",
      note: "list_voices and voice_sample spend nothing; narrate only after the person approved the text and heard the voice",
    },
    ways: [{ needs: ["elevenlabs"], cost: "credits (about one per character, half with the fast model; the same text with the same voice is never paid twice)" }],
  },
  {
    id: "loudness",
    title: "Even and standard volume",
    what: "Level volume: a clip plays at the standard loudness for speech whatever level its file was recorded at (one gain measured from the file), so people and files sound equally loud. Standard volume: a final render brings the whole mix to -14 LUFS, what the video sites play at.",
    how: { fields: ["clips[].audio.level"], skill: "chriscut-audio", tools: ["level_volume"], manual: ["clips"], note: "never write audio.level by hand: call level_volume" },
    ways: [{ needs: [], cost: "local (a few seconds per file the first time, then cached)" }],
    extension: true,
  },
  {
    id: "beats",
    title: "Beats of the music",
    what: "The tempo and the time of every beat of a music file, in file and in timeline seconds: cut, place b-roll and time animations and captions on the beat.",
    how: { skill: "chriscut-audio", tools: ["find_beats"], note: "low confidence means no steady beat: do not cut on it" },
    ways: [{ needs: [], cost: "local (a few seconds per song the first time, then cached)" }],
    extension: true,
  },
  {
    id: "visualLog",
    title: "Visual log (what is seen)",
    what: "A text log of what is SEEN in a file: its scenes with times, a description of each and a summary, read like a transcript. Use it to understand footage without speech, choose b-roll, find a shot.",
    how: {
      skill: "chriscut-footage",
      tools: ["make_visual_log", "save_visual_log", "read_visual_log"],
      note: "read_visual_log first (the log may already exist); otherwise make_visual_log shows you the file's frames as contact sheets, you describe the scenes and save_visual_log keeps the result",
    },
    ways: [{ needs: [], cost: "local for the frames (ffmpeg); describing them is your own reading of the images" }],
    extension: true,
  },
  {
    id: "footageSearch",
    title: "Footage search",
    what: "Find the moment in the project's footage that matches a description (\"a hand opening a door\", \"wide shot of the city at night\") or that looks like another moment, or where something is talked about, in the person's own words, with file and timeline times, also in files that are not in the edit yet.",
    how: { skill: "chriscut-footage", tools: ["search_footage", "find_similar"], note: "the answer says how much of the footage it looked at" },
    ways: [
      { name: "by picture", needs: ["footageModel"], cost: "local, slow to index (in the background, about 7 minutes per hour of footage on 4 processor cores), then instant" },
      { name: "by text (transcripts and visual logs only)", needs: [], cost: "instant" },
      { name: "by the meaning of what is said", needs: ["meaningModel"], cost: "local; a transcript is read once in the background (about half a minute per hour of speech), then instant" },
      { name: "by the text written on screen", needs: ["screenTextModel"], cost: "local; a file is read once in the background (about 14 minutes per hour of footage on 2 processor cores), then instant" },
    ],
    extension: true,
  },
  {
    id: "screenText",
    title: "Text on screen",
    what: "What is WRITTEN in the picture of a file (titles, lower thirds and name tags, captions burnt in, signs, slides, credits), with times and where it is in the frame: who is on screen, what a slide says, where not to put a caption or a title. It is also in the visual log and found by the footage search.",
    how: { skill: "chriscut-footage", tools: ["read_screen_text"], note: "a letter may be read wrong: check names with screenshot before writing them" },
    ways: [{ needs: ["screenTextModel"], cost: "local; read once per file in the background (about 14 minutes per hour of footage), then instant" }],
    extension: true,
  },
  {
    id: "autoEdit",
    title: "Auto edit",
    what: "The whole edit in one request (the green Auto edit button, or \"edit this for me\"): a checkpoint of the project that one click restores, the steps shown to the person as you go, and the transcripts of everything on the timeline made before you plan.",
    how: {
      tools: ["begin_auto_edit", "auto_edit_progress", "ensure_transcripts", "save_auto_edit_chip"],
      skill: "chriscut-auto-edit",
      note: "begin_auto_edit before the first change; build with every capability of this list that fits; save_auto_edit_chip adds an option to the card for what the person keeps asking for",
    },
    ways: [{ needs: [], cost: "instant (the checkpoint and the steps); ensure_transcripts costs what Transcription costs" }],
    extension: true,
  },
  {
    id: "memory",
    title: "Memories",
    what: "What the person prefers and what was settled for this video, kept between conversations: save by yourself what you learn, and say which memories you are applying.",
    how: { tools: ["remember", "forget", "memory_applied"], skill: "chriscut", note: "the rules are in the base skill (Memories): global for how they always work, project for this video's own facts; not sure: project" },
    ways: instant,
    extension: true,
  },  {
    id: "editMemory",
    title: "The record of edits",
    what: "ChrisCut's record of each finished video and of the person's habits.",
    how: { tools: ["list_edits", "read_edit"], fields: ["digest"], skill: "chriscut", note: "never write `digest`" },
    ways: instant,
    extension: true,
  },
];

/** What the server knows of this machine: true/false, or absent when it cannot tell (then taken as available). */
export type RequirementState = Partial<Record<Requirement, boolean>>;

export interface CapabilityContext {
  /** Animation engines enabled (HyperFrames always is). */
  engines: { remotion: boolean };
  /** Is this tool of a ChatExtension registered? Default: every one is. */
  hasTool?: (name: string) => boolean;
}

export interface WayState {
  name?: string;
  cost: string;
  ready: boolean;
  /** What is missing, in words for the person (empty when ready). */
  needs: string[];
}

export interface CapabilityState {
  id: string;
  title: string;
  what: string;
  how: CapabilityHow;
  /** Any way is ready. */
  ready: boolean;
  ways: WayState[];
  /** The parts that need more, each with what is missing (absent when the capability has none). */
  extras?: { what: string; ready: boolean; needs: string[] }[];
}

/** The capabilities visible on this machine, each with the state of its ways. */
export function capabilityStates(state: RequirementState, ctx: CapabilityContext): CapabilityState[] {
  const out: CapabilityState[] = [];
  for (const c of CAPABILITIES) {
    if (c.engine && !ctx.engines[c.engine]) continue;
    let how = c.how;
    if (c.extension && ctx.hasTool) {
      const tools = (c.how.tools ?? []).filter((n) => ctx.hasTool!(n));
      if (!tools.length) continue;
      how = { ...c.how, tools };
    }
    const missing = (needs: Requirement[]) => needs.filter((r) => state[r] === false).map((r) => REQUIREMENTS[r].needs);
    const ways = c.ways.map((w): WayState => {
      const needs = missing(w.needs);
      return { ...(w.name ? { name: w.name } : {}), cost: w.cost, ready: !needs.length, needs };
    });
    const extras = c.extras?.map((e) => ({ what: e.what, ready: !missing(e.needs).length, needs: missing(e.needs) }));
    out.push({ id: c.id, title: c.title, what: c.what, how, ready: ways.some((w) => w.ready), ways, ...(extras ? { extras } : {}) });
  }
  return out;
}

/** `a.x`, `a.y`, `b` → "`a.{x, y}`, `b`" (at most `max` names of a group, then "…"). */
export function fieldsText(fields: string[], max = 8): string {
  const groups = new Map<string, string[]>();
  for (const path of fields) {
    const at = path.lastIndexOf(".");
    const prefix = at < 0 ? "" : path.slice(0, at);
    groups.set(prefix, [...(groups.get(prefix) ?? []), path.slice(at + 1)]);
  }
  return [...groups]
    .map(([prefix, keys]) => {
      if (!prefix) return keys.map((k) => `\`${k}\``).join(", ");
      if (keys.length === 1) return `\`${prefix}.${keys[0]}\``;
      return `\`${prefix}.{${keys.slice(0, max).join(", ")}${keys.length > max ? ", …" : ""}}\``;
    })
    .join(", ");
}

function wayText(w: WayState, named: boolean): string {
  const state = w.ready ? "ready" : `needs: ${w.needs.join("; and ")}`;
  return `${named && w.name ? `${w.name}: ` : ""}${state} · ${w.cost}`;
}

/** One capability as a line of the prompt. */
export function capabilityLine(c: CapabilityState): string {
  const how: string[] = [];
  if (c.how.tools?.length) how.push(c.how.tools.join(", "));
  if (c.how.fields?.length) how.push(fieldsText(c.how.fields));
  if (c.how.note) how.push(c.how.note);
  const read = [c.how.skill ? `skill \`${c.how.skill}\`` : "", c.how.manual?.length ? `manual ${c.how.manual.map((m) => `«${m}»`).join(", ")}` : ""].filter(Boolean).join(", ");
  const named = c.ways.length > 1;
  // A part that works is not worth a word; one that does not is.
  const extras = (c.extras ?? []).filter((e) => !e.ready).map((e) => `${e.what}: needs: ${e.needs.join("; and ")}`);
  return `- **${c.title}** (${c.id}): ${c.what} How: ${how.join("; ")}${read ? ` (read: ${read})` : ""}. State: ${[...c.ways.map((w) => wayText(w, named)), ...extras].join(" | ")}.`;
}

export const CAPABILITIES_HEADING = "## What this editor can do here";

/** The prompt section: every capability visible here, one line each, with its state on this machine. */
export function capabilitiesSection(states: CapabilityState[], toolPrefix: string): string {
  return `${CAPABILITIES_HEADING}
Every feature of ChrisCut, as it is on this computer right now. Use whatever fits the request, not only what you used before: a good edit combines them. On each line: what it is for; how (tools, called as ${toolPrefix}<name>, and fields of the project file, changed with patch_project; in brackets the skill and the manual sections below to read before using it); and its state. "ready" works now. "needs: …" does not work until the person does what it says: tell them what and where, do not try it. Costs: "instant" is a change of the project; "local, slow" runs on this computer in the background (the interface shows the progress); "credits" spends the credits of the person's own ElevenLabs account: say so before a large use. The state can change while you talk (a key added, a model downloaded): ${toolPrefix}get_capabilities gives it again.
${states.map(capabilityLine).join("\n")}`;
}
