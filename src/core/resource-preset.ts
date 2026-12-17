/**
 * Library presets: what a clip made from a file of the library (the
 * "resources" folder) gets when it is used — a chroma key in the file's
 * background colour, a size and corner, a volume… Stored per file and per
 * folder in the library's `.recursos.json`; folders pass theirs down to every
 * file under them (`resolvePreset`). `applyPreset` writes a preset onto a
 * clip; `presetFromClip` is its inverse (keep the two in step when a key is
 * added). A preset never says WHERE or WHEN a clip goes (no time, no track).
 *
 * Pure: no Node imports (the interface in `web/` uses it).
 */
import { z } from "zod";
import { CHROMA_PRESETS, ChromaKeySchema, ClipSchema, CropSchema, MAX_SPEED, MIN_SPEED, type Clip } from "../schema/project.js";
import { placeClip } from "./layout.js";

export const PLACE_ANCHORS = ["top-left", "top", "top-right", "left", "center", "right", "bottom-left", "bottom", "bottom-right"] as const;
export type PlaceAnchor = (typeof PLACE_ANCHORS)[number];

/** Where the picture sits, in a way that works in any frame size. */
export const ResourcePlaceSchema = z.strictObject({
  anchor: z.enum(PLACE_ANCHORS).default("center"),
  /** Width of the picture as a fraction of the FRAME width (0.01 to 2). Absent: the size `fit` gives. */
  width: z.number().min(0.01).max(2).optional(),
  /** Gap to the frame's edges as a fraction of the FRAME WIDTH (the same pixels on both axes). */
  margin: z.number().min(0).max(0.45).default(0.04),
});
export type ResourcePlace = z.infer<typeof ResourcePlaceSchema>;

/** Every field optional and WITHOUT its default (zod's `.partial()` keeps defaults, which would fill a stored preset). */
function withoutDefaults<S extends z.ZodObject>(schema: S): ReturnType<S["partial"]> {
  const shape = Object.fromEntries(Object.entries(schema.shape).map(([k, v]) => [k, (v instanceof z.ZodDefault ? v.unwrap() : v).optional()]));
  return z.object(shape) as unknown as ReturnType<S["partial"]>;
}
/** A clip's `chromaKey`, every field optional (defaults fill in when it is applied). */
const ChromaKeyPresetSchema = withoutDefaults(ChromaKeySchema);
/** A clip's `crop`, every field optional. */
const CropPresetSchema = withoutDefaults(CropSchema);

export const ResourcePresetSchema = z.strictObject({
  /** Chroma key. Same fields as a clip's `chromaKey`. */
  chromaKey: ChromaKeyPresetSchema.nullable().optional(),
  /** `transform.fit` of the clip. */
  fit: z.enum(["contain", "cover", "fill", "none"]).nullable().optional(),
  /** Size and corner; when present it decides `transform.fit`, `scale`, `x`, `y`. */
  place: ResourcePlaceSchema.nullable().optional(),
  opacity: z.number().min(0).max(1).nullable().optional(),
  rotation: z.number().min(-360).max(360).nullable().optional(),
  /** Seconds an IMAGE clip lasts (default: the editor's 5 s). Ignored for video, audio, animations. */
  duration: z.number().positive().max(3600).nullable().optional(),
  speed: z.number().min(MIN_SPEED).max(MAX_SPEED).nullable().optional(),
  audio: z
    .strictObject({
      volume: z.number().min(0).max(4).optional(),
      muted: z.boolean().optional(),
      fadeIn: z.number().min(0).max(60).optional(),
      fadeOut: z.number().min(0).max(60).optional(),
      /** true: automatic ducking (`audio.duck = {}`). */
      duck: z.boolean().optional(),
    })
    .nullable()
    .optional(),
  /** Fade in / fade out of the picture and sound (a `dissolve` transition of this many seconds). */
  fadeIn: z.number().positive().max(30).nullable().optional(),
  fadeOut: z.number().positive().max(30).nullable().optional(),
  crop: CropPresetSchema.nullable().optional(),
  /** true: the blurred backdrop behind the clip (`clip.backdrop` with its defaults). */
  backdrop: z.boolean().nullable().optional(),
  /** true: "Remove background" (`clip.cutout` with its defaults). */
  cutout: z.boolean().nullable().optional(),
  /** "tarja": the clip is a lower third. */
  role: z.enum(["tarja"]).nullable().optional(),
  /** Animation items: default values of the animation's variables (`clip.variables`). */
  variables: z
    .record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_-]*$/), z.union([z.string(), z.number(), z.boolean()]))
    .nullable()
    .optional(),
});
export type ResourcePreset = z.infer<typeof ResourcePresetSchema>;
/** A preset after inheritance: no key is null. */
export type ResolvedPreset = { [K in keyof ResourcePreset]?: NonNullable<ResourcePreset[K]> };
export type PresetKey = keyof ResourcePreset;
export const PRESET_KEYS = Object.keys(ResourcePresetSchema.shape) as PresetKey[];

/** What the four old categories did, as presets (they become ordinary folder presets once). */
export const STARTER_PRESETS: Record<"transitions" | "logos" | "bumpers" | "music", ResourcePreset> = {
  transitions: { chromaKey: { enabled: true, color: "green", similarity: 0.15, blend: 0.08 }, fit: "cover" },
  logos: { place: { anchor: "top-right", width: 0.22, margin: 0.04 }, opacity: 0.9 },
  bumpers: { fit: "cover" },
  music: { audio: { volume: 0.3, duck: true }, fadeOut: 2 },
};

/** A chroma colour named in a file name ("wipe azul.mp4" → blue). */
export function chromaColorFromName(name: string): "green" | "blue" | "magenta" | undefined {
  const n = name.toLowerCase();
  if (/azul|blue/.test(n)) return "blue";
  if (/magenta|rosa|pink/.test(n)) return "magenta";
  if (/verde|green/.test(n)) return "green";
  return undefined;
}

/** Parses a stored preset; anything that does not parse is treated as absent (a hand-edited sidecar never breaks the listing). */
export function parsePreset(v: unknown): ResourcePreset | undefined {
  if (v === undefined || v === null) return undefined;
  const r = ResourcePresetSchema.safeParse(v);
  return r.success ? r.data : undefined;
}

/** Drops absent keys; undefined when nothing is left. */
export function compactPreset<T extends ResourcePreset | ResolvedPreset>(p: T | undefined): T | undefined {
  if (!p) return undefined;
  const out = {} as Record<string, unknown>;
  for (const [k, v] of Object.entries(p)) if (v !== undefined) out[k] = v;
  return Object.keys(out).length ? (out as T) : undefined;
}

/**
 * Inheritance. `chain`: presets from the outermost folder to the file itself
 * (root folder first, the file's own preset last); undefined entries are
 * skipped. A key's value replaces the one before it (no deep merge); `null`
 * removes it. A chroma key that came from a folder (not the file's own) with a
 * named colour takes the colour the file's name says, if it says one.
 */
export function resolvePreset(chain: (ResourcePreset | undefined)[], fileName?: string): ResolvedPreset {
  const out: Record<string, unknown> = {};
  let chromaFromFolder = false;
  chain.forEach((p, i) => {
    if (!p) return;
    const own = i === chain.length - 1;
    for (const [k, v] of Object.entries(p)) {
      if (v === undefined) continue;
      if (v === null) delete out[k];
      else out[k] = structuredClone(v);
      if (k === "chromaKey") chromaFromFolder = !own && v !== null;
    }
  });
  const ck = out.chromaKey as { color?: string } | undefined;
  if (ck && chromaFromFolder && fileName && (ck.color === undefined || ck.color in CHROMA_PRESETS)) {
    const hint = chromaColorFromName(fileName);
    if (hint) out.chromaKey = { ...ck, color: hint };
  }
  return out as ResolvedPreset;
}

/** The chain of presets for a file at `rel` ("A/B/x.mp4"): "", "A", "A/B", then the file. */
export function presetChain(rel: string, folderPreset: (folder: string) => ResourcePreset | undefined, filePreset?: ResourcePreset, isFolder = false): (ResourcePreset | undefined)[] {
  const parts = rel.split("/").filter(Boolean);
  const folders = isFolder ? parts : parts.slice(0, -1);
  const chain: (ResourcePreset | undefined)[] = [folderPreset("")];
  for (let i = 1; i <= folders.length; i++) chain.push(folderPreset(folders.slice(0, i).join("/")));
  if (!isFolder) chain.push(filePreset);
  return chain;
}

export type PresetKind = "video" | "image" | "audio" | "animation";

export interface PresetTarget {
  /** The media's width and height (0 for audio). */
  source: { width: number; height: number };
  /** frameSize(project). */
  frame: { width: number; height: number };
  kind: PresetKind;
}

const round3 = (n: number) => Number(n.toFixed(3));
const round4 = (n: number) => Number(n.toFixed(4));

/** The clip with the preset applied (a new object; the input is not changed). */
export function applyPreset(clip0: Clip, preset: ResolvedPreset, o: PresetTarget): Clip {
  const clip = structuredClone(clip0);
  const picture = o.kind === "video" || o.kind === "image" || o.kind === "animation";
  const tr = clip.transform;
  // 1. chroma key
  if (preset.chromaKey && (o.kind === "video" || o.kind === "image")) clip.chromaKey = ChromaKeySchema.parse({ enabled: true, similarity: 0.15, blend: 0.08, ...preset.chromaKey });
  // 2. fit
  if (preset.fit && picture) tr.fit = preset.fit;
  // 3. place
  const place = preset.place ? ResourcePlaceSchema.parse(preset.place) : undefined;
  if (place && picture && o.source.width > 0 && o.source.height > 0) {
    const W = o.frame.width;
    const H = o.frame.height;
    const m = Math.round(place.margin * W);
    let w: number;
    let h: number;
    if (place.width !== undefined) {
      tr.fit = "none";
      tr.scale = round3((place.width * W) / o.source.width);
      w = o.source.width * tr.scale;
      h = o.source.height * tr.scale;
    } else {
      const box = placeClip(o.source, o.frame, { ...tr });
      w = box.width;
      h = box.height;
    }
    const a = place.anchor;
    if (a === "center") {
      delete tr.x;
      delete tr.y;
    } else {
      const x = a.includes("left") ? m + w / 2 : a.includes("right") ? W - m - w / 2 : W / 2;
      const y = a.startsWith("top") ? m + h / 2 : a.startsWith("bottom") ? H - m - h / 2 : H / 2;
      tr.x = Math.round(x);
      tr.y = Math.round(y);
    }
  }
  // 4. opacity, rotation
  if (preset.opacity !== undefined && picture) tr.opacity = preset.opacity;
  if (preset.rotation !== undefined && picture) tr.rotation = preset.rotation;
  // 5. duration (images)
  if (preset.duration !== undefined && o.kind === "image") {
    clip.duration = preset.duration;
    delete clip.out;
  }
  // 6. speed
  if (preset.speed !== undefined && (o.kind === "video" || o.kind === "audio")) {
    if (preset.speed === 1) delete clip.speed;
    else clip.speed = preset.speed;
  }
  // 7. audio
  if (preset.audio) {
    const a = preset.audio;
    if (a.volume !== undefined) clip.audio.volume = a.volume;
    if (a.muted !== undefined) clip.audio.muted = a.muted;
    if (a.fadeIn !== undefined) clip.audio.fadeIn = a.fadeIn;
    if (a.fadeOut !== undefined) clip.audio.fadeOut = a.fadeOut;
    if (a.duck === true) clip.audio.duck = {};
    else if (a.duck === false) delete clip.audio.duck;
  }
  // 8. fades (a dissolve with nothing touching = a fade from / to transparent)
  if (preset.fadeIn) clip.transitionIn = { type: "dissolve", duration: preset.fadeIn };
  if (preset.fadeOut) clip.transitionOut = { type: "dissolve", duration: preset.fadeOut };
  // 9. crop
  if (preset.crop && picture) clip.crop = CropSchema.parse(preset.crop);
  // 10. backdrop, cutout: the same objects the inspector's switches write
  if (preset.backdrop && (o.kind === "video" || o.kind === "image")) clip.backdrop = { blur: 0.5 };
  if (preset.cutout && (o.kind === "video" || o.kind === "image")) clip.cutout = {};
  // 11. role
  if (preset.role) clip.role = preset.role;
  // 12. variables
  if (preset.variables && Object.keys(preset.variables).length) clip.variables = { ...clip.variables, ...preset.variables };
  return ClipSchema.parse(clip);
}

/** Shortens a clip's fades so each is at most half the clip's length. */
export function clampFades(clip: Clip, length: number): void {
  const half = Math.max(0.01, length / 2);
  if (clip.transitionIn && clip.transitionIn.duration > half) clip.transitionIn.duration = round3(half);
  if (clip.transitionOut && clip.transitionOut.duration > half) clip.transitionOut.duration = round3(half);
}

/**
 * The inverse of `applyPreset`: the settings of a clip as a preset, writing a
 * key only when the clip differs from a fresh clip. Never captured:
 * keyframes, reframe, autoZoom, audio.voice, transcript, in/out, start,
 * track, name (they belong to one edit, not to the file).
 */
export function presetFromClip(clip: Clip, o: PresetTarget): ResourcePreset {
  const p: ResourcePreset = {};
  const picture = o.kind === "video" || o.kind === "image" || o.kind === "animation";
  const tr = clip.transform;
  if (clip.chromaKey && clip.chromaKey.enabled !== false) p.chromaKey = { color: clip.chromaKey.color, similarity: clip.chromaKey.similarity, blend: clip.chromaKey.blend };
  if (picture && o.source.width > 0 && o.source.height > 0) {
    const W = o.frame.width;
    const H = o.frame.height;
    const box = placeClip(o.source, o.frame, tr);
    if (Math.abs(box.cx - W / 2) <= 1 && Math.abs(box.cy - H / 2) <= 1 && tr.scale === 1) {
      if (tr.fit !== (o.kind === "image" ? "none" : "contain")) p.fit = tr.fit;
    } else {
      const hz = box.cx < W / 3 ? "left" : box.cx > (2 * W) / 3 ? "right" : "";
      const vt = box.cy < H / 3 ? "top" : box.cy > (2 * H) / 3 ? "bottom" : "";
      const anchor = (vt && hz ? `${vt}-${hz}` : vt || hz || "center") as PlaceAnchor;
      let margin: number;
      if (hz === "left") margin = (box.cx - box.width / 2) / W;
      else if (hz === "right") margin = (W - box.cx - box.width / 2) / W;
      else if (vt === "top") margin = (box.cy - box.height / 2) / W;
      else if (vt === "bottom") margin = (H - box.cy - box.height / 2) / W;
      else margin = 0.04;
      p.place = { anchor, width: Math.min(2, Math.max(0.01, round4(box.width / W))), margin: round4(Math.min(0.45, Math.max(0, margin))) };
    }
  }
  if (picture && tr.opacity !== 1) p.opacity = tr.opacity;
  if (picture && tr.rotation !== 0) p.rotation = Math.max(-360, Math.min(360, tr.rotation));
  if (o.kind === "image" && clip.duration) p.duration = Math.min(3600, clip.duration);
  if (clip.speed !== undefined && clip.speed !== 1 && (o.kind === "video" || o.kind === "audio")) p.speed = clip.speed;
  const au = clip.audio;
  const audio: NonNullable<ResourcePreset["audio"]> = {};
  if (au.volume !== 1) audio.volume = au.volume;
  if (au.muted) audio.muted = true;
  if (au.fadeIn) audio.fadeIn = au.fadeIn;
  if (au.fadeOut) audio.fadeOut = au.fadeOut;
  if (au.duck) audio.duck = true;
  if (Object.keys(audio).length) p.audio = audio;
  if (clip.transitionIn && clip.transitionIn.cross !== true) p.fadeIn = clip.transitionIn.duration;
  if (clip.transitionOut && clip.transitionOut.cross !== true) p.fadeOut = clip.transitionOut.duration;
  const cr = clip.crop;
  if (cr && (cr.left > 0 || cr.top > 0 || cr.right > 0 || cr.bottom > 0 || cr.feather > 0)) p.crop = { ...cr };
  if (clip.backdrop) p.backdrop = true;
  if (clip.cutout) p.cutout = true;
  if (clip.role) p.role = clip.role;
  if (clip.variables && Object.keys(clip.variables).length) p.variables = { ...clip.variables };
  return p;
}
